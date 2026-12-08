import {
  db as firestoreClientDb,
  storage as firebaseClientStorage,
  collection,
  doc,
  getDoc,
  getDocs,
  setDoc,
  updateDoc,
  onSnapshot,
  query,
  where,
  runTransaction,
  writeBatch,
  ref,
  uploadBytes,
  getDownloadURL,
} from '../firebase';
import {
  Booking,
  BookingPaymentEntry,
  BookingPaymentMethod,
  GuestCRM,
  HousekeepingTask,
  RoomUnit,
} from '../types';
import {
  OperationType,
  handleFirestoreError,
  requireDb,
  requireStorage,
  stripUndefined,
} from './firestoreBase';
import {
  diffNights,
  formatShortDate,
  getTodayISO,
  hasDateOverlap,
  resolveBookingDatesISO,
  ROOM_CATEGORIES_META,
} from '../utils/bookingUtils';

export { ROOM_CATEGORIES_META };

export function subscribeBookings(
  onData: (bookings: Booking[]) => void,
  onError: (err: Error) => void
) {
  if (!firestoreClientDb) {
    onData([]);
    return () => {};
  }
  const q = query(collection(firestoreClientDb, 'bookings'));
  return onSnapshot(
    q,
    (snapshot) => {
      const list: Booking[] = snapshot.docs.map((d) => {
        const data = d.data() as Booking;
        return {
          ...data,
          id: d.id,
        };
      });
      list.sort((a, b) => {
        const aDate = resolveBookingDatesISO(a).checkInISO;
        const bDate = resolveBookingDatesISO(b).checkInISO;
        return aDate.localeCompare(bDate);
      });
      onData(list);
    },
    (error) => {
      onError(error);
    }
  );
}

export function subscribeRooms(
  onData: (rooms: RoomUnit[]) => void,
  onError: (err: Error) => void
) {
  if (!firestoreClientDb) {
    onData([]);
    return () => {};
  }
  const q = query(collection(firestoreClientDb, 'rooms'));
  return onSnapshot(
    q,
    (snapshot) => {
      const list: RoomUnit[] = snapshot.docs.map((d) => ({
        ...(d.data() as RoomUnit),
        id: d.id,
      }));
      list.sort((a, b) => a.roomNumber.localeCompare(b.roomNumber));
      onData(list);
    },
    (error) => {
      onError(error);
    }
  );
}

export function subscribeGuests(
  onData: (guests: GuestCRM[]) => void,
  onError: (err: Error) => void
) {
  if (!firestoreClientDb) {
    onData([]);
    return () => {};
  }
  const q = query(collection(firestoreClientDb, 'guests'));
  return onSnapshot(
    q,
    (snapshot) => {
      const list: GuestCRM[] = snapshot.docs.map((d) => ({
        ...(d.data() as GuestCRM),
        id: d.id,
      }));
      onData(list);
    },
    (error) => {
      onError(error);
    }
  );
}



export async function createReservationAtomic(
  newBooking: Booking,
  room: RoomUnit
): Promise<Booking> {
  const db = requireDb();
  const { checkInISO, checkOutISO } = resolveBookingDatesISO(newBooking);
  const nights = diffNights(checkInISO, checkOutISO);
  if (nights <= 0) {
    throw new Error('Check-out date must be at least 1 night after check-in date.');
  }

  // Query active bookings for this room outside transaction to check candidate docs, then verify inside transaction
  const roomBookingsSnap = await getDocs(
    query(collection(db, 'bookings'), where('roomId', '==', room.id))
  );
  const candidateDocRefs = roomBookingsSnap.docs.map((d) => doc(db, 'bookings', d.id));

  // Look up existing guest by phone/email to avoid duplicates
  const normalizedPhone = newBooking.guestPhone.replace(/\s+/g, '');
  const guestsSnap = await getDocs(collection(db, 'guests'));
  const existingGuestDoc = guestsSnap.docs.find((g) => {
    const data = g.data() as GuestCRM;
    const phoneMatch = data.phone?.replace(/\s+/g, '') === normalizedPhone && normalizedPhone.length >= 8;
    const emailMatch =
      newBooking.guestEmail &&
      data.email?.toLowerCase() === newBooking.guestEmail.toLowerCase();
    return phoneMatch || emailMatch;
  });

  const guestId = existingGuestDoc?.id || newBooking.guestId || `guest-${Date.now()}`;
  const finalBooking: Booking = stripUndefined({
    ...newBooking,
    guestId,
    roomId: room.id,
    roomNumber: room.roomName,
    roomType: room.categoryName,
    roomCategory: room.categoryName,
    nights,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  });

  await runTransaction(db, async (tx) => {
    const roomSnap = await tx.get(doc(db, 'rooms', room.id));
    if (!roomSnap.exists()) {
      throw new Error(`${room.roomName} no longer exists in room inventory.`);
    }
    const roomData = roomSnap.data() as RoomUnit;
    if (roomData.status === 'Maintenance') {
      throw new Error(`${room.roomName} is currently under Maintenance and cannot be booked.`);
    }
    const todayISO = getTodayISO();
    if (
      checkInISO <= todayISO &&
      checkOutISO > todayISO &&
      (roomData.status === 'Deep Clean' || roomData.status === 'Occupied')
    ) {
      throw new Error(
        `${room.roomName} is currently marked "${roomData.status}" for today and cannot be booked for immediate stay.`
      );
    }

    for (const refDoc of candidateDocRefs) {
      const snap = await tx.get(refDoc);
      if (!snap.exists()) continue;
      const existing = snap.data() as Booking;
      if (existing.bookingStatus === 'Cancelled' || existing.bookingStatus === 'Checked-out') {
        continue;
      }
      const { checkInISO: bStart, checkOutISO: bEnd } = resolveBookingDatesISO(existing);
      const existingPhone = existing.guestPhone?.replace(/\s+/g, '');
      if (
        normalizedPhone.length >= 8 &&
        existingPhone === normalizedPhone &&
        bStart === checkInISO &&
        bEnd === checkOutISO
      ) {
        throw new Error(
          `Duplicate reservation prevented: ${existing.guestName} already has ${existing.bookingCode || existing.id} for these exact dates.`
        );
      }
      if (hasDateOverlap(checkInISO, checkOutISO, bStart, bEnd)) {
        throw new Error(
          `Date conflict: ${room.roomName} is already reserved for ${existing.guestName} (${bStart} to ${bEnd}).`
        );
      }
    }

    // Write booking
    tx.set(doc(db, 'bookings', finalBooking.id), finalBooking);

    // Upsert guest CRM record cleanly without duplicating
    if (existingGuestDoc) {
      const prevGuest = existingGuestDoc.data() as GuestCRM;
      const updatedVisits = [
        {
          id: `vh-${finalBooking.id}`,
          roomName: `${room.roomName} (${room.categoryName})`,
          dateRange: `${finalBooking.startDate} - ${finalBooking.endDate}`,
          nightsCount: nights,
          status: 'Upcoming' as const,
        },
        ...(prevGuest.visitHistory || []),
      ];
      tx.update(doc(db, 'guests', guestId), stripUndefined({
        name: finalBooking.guestName,
        phone: finalBooking.guestPhone,
        email: finalBooking.guestEmail || prevGuest.email,
        location: finalBooking.guestCity || prevGuest.location,
        visitHistory: updatedVisits,
      }));
    } else {
      const freshGuest: GuestCRM = {
        id: guestId,
        name: finalBooking.guestName,
        phone: finalBooking.guestPhone,
        email: finalBooking.guestEmail || '',
        location: finalBooking.guestCity || 'India',
        avatar: '',
        isVIP: false,
        birthday: '',
        anniversary: finalBooking.occasionTag === 'Anniversary' ? 'Logged' : '',
        preferences: finalBooking.preferences || [],
        generalNotes: finalBooking.conciergeRequest || finalBooking.notes[0] || '',
        visitHistory: [
          {
            id: `vh-${finalBooking.id}`,
            roomName: `${room.roomName} (${room.categoryName})`,
            dateRange: `${finalBooking.startDate} - ${finalBooking.endDate}`,
            nightsCount: nights,
            status: 'Upcoming',
          },
        ],
        feedback: [],
        payments: [],
      };
      tx.set(doc(db, 'guests', guestId), stripUndefined(freshGuest));
    }

    // Write invoice doc
    const invoiceDocId = finalBooking.invoice.invoiceNumber.replace(/[^\w-]/g, '_');
    tx.set(doc(db, 'invoices', invoiceDocId), stripUndefined({
      id: invoiceDocId,
      invoiceNumber: finalBooking.invoice.invoiceNumber,
      bookingId: finalBooking.id,
      guestId,
      guestName: finalBooking.guestName,
      guestPhone: finalBooking.guestPhone,
      guestEmail: finalBooking.guestEmail,
      roomNumber: finalBooking.roomNumber,
      issueDate: finalBooking.invoice.date,
      dueDate: finalBooking.invoice.date,
      items: finalBooking.invoice.items.map((it, idx) => ({
        id: `it-${finalBooking.id}-${idx + 1}`,
        description: it.description,
        sacCode: it.sacCode || finalBooking.sacCode || '996311',
        qty: it.qty,
        unitPrice: it.price,
        gstRate: it.gstRate ?? finalBooking.gstRateApplied ?? 12,
        amount: it.amount,
        gstAmount: Math.round((it.amount * (it.gstRate ?? finalBooking.gstRateApplied ?? 12)) / 100),
      })),
      subtotal: finalBooking.invoice.subtotal,
      cgstAmount: finalBooking.invoice.cgst,
      sgstAmount: finalBooking.invoice.sgst,
      igstAmount: finalBooking.invoice.igst || 0,
      gstAmount: finalBooking.invoice.cgst + finalBooking.invoice.sgst + (finalBooking.invoice.igst || 0),
      discount: finalBooking.discount || 0,
      totalAmount: finalBooking.amount,
      paidAmount: finalBooking.advancePaid || 0,
      dueAmount: finalBooking.balanceDue ?? finalBooking.amount,
      status:
        finalBooking.paymentStatus === 'Paid'
          ? 'Paid'
          : finalBooking.paymentStatus === 'Partial'
            ? 'Partial'
            : 'Pending',
    }));

    // Write payment doc if verified advance > 0
    if (finalBooking.payments && finalBooking.payments.length > 0) {
      for (const pay of finalBooking.payments) {
        tx.set(doc(db, 'payments', pay.id), stripUndefined({
          ...pay,
          bookingId: finalBooking.id,
          guestName: finalBooking.guestName,
          folioNumber: finalBooking.folioNumber || finalBooking.invoice.invoiceNumber,
        }));
      }
    }
  });

  return finalBooking;
}

export async function editReservationAtomic(
  updatedBooking: Booking,
  room: RoomUnit
): Promise<Booking> {
  const db = requireDb();
  const { checkInISO, checkOutISO } = resolveBookingDatesISO(updatedBooking);
  const nights = diffNights(checkInISO, checkOutISO);
  if (nights <= 0) {
    throw new Error('Check-out date must be at least 1 night after check-in date.');
  }

  const roomBookingsSnap = await getDocs(
    query(collection(db, 'bookings'), where('roomId', '==', room.id))
  );
  const candidateRefs = roomBookingsSnap.docs.map((d) => doc(db, 'bookings', d.id));

  const nextBooking: Booking = stripUndefined({
    ...updatedBooking,
    roomId: room.id,
    roomNumber: room.roomName,
    roomType: room.categoryName,
    roomCategory: room.categoryName,
    nights,
    updatedAt: new Date().toISOString(),
  });

  await runTransaction(db, async (tx) => {
    const roomSnap = await tx.get(doc(db, 'rooms', room.id));
    if (roomSnap.exists() && (roomSnap.data() as RoomUnit).status === 'Maintenance') {
      throw new Error(`${room.roomName} is currently under Maintenance.`);
    }

    for (const refDoc of candidateRefs) {
      const snap = await tx.get(refDoc);
      if (!snap.exists()) continue;
      const existing = snap.data() as Booking;
      if (existing.id === nextBooking.id) continue;
      if (existing.bookingStatus === 'Cancelled' || existing.bookingStatus === 'Checked-out') {
        continue;
      }
      const { checkInISO: bStart, checkOutISO: bEnd } = resolveBookingDatesISO(existing);
      if (hasDateOverlap(checkInISO, checkOutISO, bStart, bEnd)) {
        throw new Error(
          `Date conflict: ${room.roomName} is already booked by ${existing.guestName} (${bStart} to ${bEnd}).`
        );
      }
    }

    tx.set(doc(db, 'bookings', nextBooking.id), nextBooking, { merge: true });

    const invoiceDocId = nextBooking.invoice.invoiceNumber.replace(/[^\w-]/g, '_');
    tx.set(
      doc(db, 'invoices', invoiceDocId),
      stripUndefined({
        id: invoiceDocId,
        invoiceNumber: nextBooking.invoice.invoiceNumber,
        bookingId: nextBooking.id,
        guestName: nextBooking.guestName,
        guestPhone: nextBooking.guestPhone,
        guestEmail: nextBooking.guestEmail,
        roomNumber: nextBooking.roomNumber,
        items: nextBooking.invoice.items.map((it, idx) => ({
          id: `it-${nextBooking.id}-${idx + 1}`,
          description: it.description,
          sacCode: it.sacCode || nextBooking.sacCode || '996311',
          qty: it.qty,
          unitPrice: it.price,
          gstRate: it.gstRate ?? nextBooking.gstRateApplied ?? 12,
          amount: it.amount,
          gstAmount: Math.round((it.amount * (it.gstRate ?? nextBooking.gstRateApplied ?? 12)) / 100),
        })),
        subtotal: nextBooking.invoice.subtotal,
        cgstAmount: nextBooking.invoice.cgst,
        sgstAmount: nextBooking.invoice.sgst,
        igstAmount: nextBooking.invoice.igst || 0,
        gstAmount:
          nextBooking.invoice.cgst + nextBooking.invoice.sgst + (nextBooking.invoice.igst || 0),
        discount: nextBooking.discount || 0,
        totalAmount: nextBooking.amount,
        paidAmount: nextBooking.advancePaid || 0,
        dueAmount: nextBooking.balanceDue ?? Math.max(0, nextBooking.amount - (nextBooking.advancePaid || 0)),
        status:
          nextBooking.paymentStatus === 'Paid'
            ? 'Paid'
            : nextBooking.paymentStatus === 'Partial'
              ? 'Partial'
              : 'Pending',
      }),
      { merge: true }
    );
  });

  return nextBooking;
}

export async function cancelBookingAtomic(booking: Booking): Promise<void> {
  try {
    const db = requireDb();
    const batch = writeBatch(db);
    batch.update(doc(db, 'bookings', booking.id), {
      bookingStatus: 'Cancelled',
      balanceDue: 0,
      updatedAt: new Date().toISOString(),
    });
    if (booking.roomId && booking.bookingStatus === 'Checked-in') {
      batch.set(doc(db, 'rooms', booking.roomId), { status: 'Available' }, { merge: true });
    }
    if (booking.invoice?.invoiceNumber) {
      const invoiceDocId = booking.invoice.invoiceNumber.replace(/[^\w-]/g, '_');
      const invRef = doc(db, 'invoices', invoiceDocId);
      const invSnap = await getDoc(invRef);
      if (invSnap.exists()) {
        batch.update(invRef, {
          dueAmount: 0,
        });
      }
    }
    await batch.commit();
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, `bookings/${booking.id}`);
  }
}

export async function checkInBookingInFirestore(booking: Booking): Promise<void> {
  try {
    const db = requireDb();
    const batch = writeBatch(db);
    batch.update(doc(db, 'bookings', booking.id), {
      bookingStatus: 'Checked-in',
      updatedAt: new Date().toISOString(),
    });
    if (booking.roomId) {
      batch.set(
        doc(db, 'rooms', booking.roomId),
        { status: 'Occupied' },
        { merge: true }
      );
    }
    await batch.commit();
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, `bookings/${booking.id}`);
  }
}

export async function checkOutBookingInFirestore(booking: Booking): Promise<void> {
  try {
    const db = requireDb();
    const batch = writeBatch(db);
    batch.update(doc(db, 'bookings', booking.id), {
      bookingStatus: 'Checked-out',
      updatedAt: new Date().toISOString(),
    });
    if (booking.roomId) {
      batch.set(
        doc(db, 'rooms', booking.roomId),
        { status: 'Deep Clean', maintenanceNote: 'Turnover clean after checkout' },
        { merge: true }
      );
    }
    // Automatically queue a Housekeeping turnover task upon checkout
    const hkTask: HousekeepingTask = {
      id: `hk-co-${booking.id}`,
      roomNumber: booking.roomNumber,
      type: booking.roomType || booking.roomCategory || 'Cottage',
      status: 'Pending',
      priority: 'High',
      photoVerified: false,
      completionTime: 'Not Started',
      checklist: [
        { id: 't1', name: 'Strip Bedding & Linen', checked: false },
        { id: 't2', name: 'Sanitize Bathroom & Fixtures', checked: false },
        { id: 't3', name: 'Replenish Minibar & Amenities', checked: false },
        { id: 't4', name: 'Dusting & Surface Polish', checked: false },
        { id: 't5', name: 'Floor Vacuuming & Mopping', checked: false },
        { id: 't6', name: 'Quality Photo Verification', checked: false },
      ],
    };
    batch.set(doc(db, 'housekeepingTasks', hkTask.id), stripUndefined(hkTask), { merge: true });
    await batch.commit();
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, `bookings/${booking.id}`);
  }
}

export async function moveBookingRoomAtomic(
  booking: Booking,
  targetRoom: RoomUnit
): Promise<void> {
  const db = requireDb();
  const { checkInISO, checkOutISO } = resolveBookingDatesISO(booking);
  const targetSnap = await getDocs(
    query(collection(db, 'bookings'), where('roomId', '==', targetRoom.id))
  );
  const candidateRefs = targetSnap.docs.map((d) => doc(db, 'bookings', d.id));

  await runTransaction(db, async (tx) => {
    const roomSnap = await tx.get(doc(db, 'rooms', targetRoom.id));
    if (!roomSnap.exists()) {
      throw new Error(`${targetRoom.roomName} no longer exists in room inventory.`);
    }
    const targetData = roomSnap.data() as RoomUnit;
    if (targetData.status === 'Maintenance') {
      throw new Error(`${targetRoom.roomName} is currently blocked under Maintenance.`);
    }
    const todayISO = getTodayISO();
    if (
      checkInISO <= todayISO &&
      checkOutISO > todayISO &&
      (targetData.status === 'Deep Clean' || targetData.status === 'Occupied')
    ) {
      throw new Error(
        `${targetRoom.roomName} is currently marked "${targetData.status}" for today.`
      );
    }

    for (const refDoc of candidateRefs) {
      const snap = await tx.get(refDoc);
      if (!snap.exists()) continue;
      const existing = snap.data() as Booking;
      if (existing.id === booking.id) continue;
      if (existing.bookingStatus === 'Cancelled' || existing.bookingStatus === 'Checked-out') {
        continue;
      }
      const { checkInISO: bStart, checkOutISO: bEnd } = resolveBookingDatesISO(existing);
      if (hasDateOverlap(checkInISO, checkOutISO, bStart, bEnd)) {
        throw new Error(
          `Cannot move to ${targetRoom.roomName}: overlapping stay with ${existing.guestName}.`
        );
      }
    }

    tx.update(doc(db, 'bookings', booking.id), {
      roomId: targetRoom.id,
      roomNumber: targetRoom.roomName,
      roomType: targetRoom.categoryName,
      roomCategory: targetRoom.categoryName,
      updatedAt: new Date().toISOString(),
    });

    if (booking.bookingStatus === 'Checked-in') {
      if (booking.roomId) {
        tx.set(doc(db, 'rooms', booking.roomId), { status: 'Deep Clean' }, { merge: true });
      }
      tx.set(doc(db, 'rooms', targetRoom.id), { status: 'Occupied' }, { merge: true });
    }
  });
}

export async function recordBookingPaymentAtomic(
  booking: Booking,
  amount: number,
  method: BookingPaymentMethod,
  referenceId: string,
  recordedBy = 'Front Desk'
): Promise<void> {
  const db = requireDb();
  if (!Number.isFinite(amount) || amount <= 0) {
    throw new Error('Payment amount must be greater than ₹0.');
  }
  if (method !== 'Cash' && !referenceId.trim()) {
    throw new Error(`Transaction / UTR reference is required for ${method}.`);
  }

  const entry: BookingPaymentEntry = {
    id: `pay-${Date.now()}`,
    amount: Math.round(amount),
    method,
    referenceId: referenceId.trim() || 'CASH-COUNTER',
    recordedAt: new Date().toLocaleString('en-IN', {
      day: '2-digit',
      month: 'short',
      hour: '2-digit',
      minute: '2-digit',
    }),
    recordedBy,
    type: 'Settlement',
  };

  await runTransaction(db, async (tx) => {
    const bRef = doc(db, 'bookings', booking.id);
    const snap = await tx.get(bRef);
    const current = (snap.exists() ? snap.data() : booking) as Booking;

    // Duplicate reference guard for non-cash payments
    if (
      method !== 'Cash' &&
      (current.payments || []).some(
        (p) => p.referenceId.trim().toLowerCase() === entry.referenceId.toLowerCase()
      )
    ) {
      throw new Error(`Duplicate payment reference "${entry.referenceId}" already recorded on this booking.`);
    }

    const prevAdvance = current.advancePaid ?? (current.paymentStatus === 'Paid' ? current.amount : 0);
    const remainingDue = Math.max(0, current.amount - prevAdvance);
    if (remainingDue <= 0) {
      throw new Error('This booking folio is already fully paid.');
    }
    if (entry.amount > remainingDue) {
      throw new Error(`Payment exceeds remaining balance due (₹${remainingDue.toLocaleString('en-IN')}).`);
    }

    const nextAdvance = Math.min(current.amount, prevAdvance + entry.amount);
    const nextBalance = Math.max(0, current.amount - nextAdvance);
    const nextPaymentStatus =
      nextBalance === 0 ? 'Paid' : nextAdvance > 0 ? 'Partial' : 'Unpaid';

    const nextPayments = [...(current.payments || []), entry];

    tx.update(bRef, stripUndefined({
      advancePaid: nextAdvance,
      balanceDue: nextBalance,
      paymentStatus: nextPaymentStatus,
      payments: nextPayments,
      updatedAt: new Date().toISOString(),
    }));

    tx.set(doc(db, 'payments', entry.id), stripUndefined({
      ...entry,
      bookingId: booking.id,
      guestName: current.guestName,
      folioNumber: current.folioNumber || current.invoice.invoiceNumber,
    }));

    const invoiceDocId = current.invoice.invoiceNumber.replace(/[^\w-]/g, '_');
    tx.set(
      doc(db, 'invoices', invoiceDocId),
      stripUndefined({
        paidAmount: nextAdvance,
        dueAmount: nextBalance,
        paymentMethod: method,
        paymentReference: entry.referenceId,
        status: nextPaymentStatus === 'Paid' ? 'Paid' : nextPaymentStatus === 'Partial' ? 'Partial' : 'Pending',
      }),
      { merge: true }
    );
  });
}

export async function updateBookingFieldsInFirestore(
  bookingId: string,
  patch: Partial<Booking>
): Promise<void> {
  try {
    const db = requireDb();
    await updateDoc(doc(db, 'bookings', bookingId), stripUndefined({
      ...patch,
      updatedAt: new Date().toISOString(),
    }));
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, `bookings/${bookingId}`);
  }
}

export async function updateRoomStatusInFirestore(
  roomId: string,
  status: RoomUnit['status'],
  maintenanceNote?: string
): Promise<void> {
  try {
    const db = requireDb();
    await setDoc(
      doc(db, 'rooms', roomId),
      stripUndefined({ status, maintenanceNote: maintenanceNote || '' }),
      { merge: true }
    );
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, `rooms/${roomId}`);
  }
}

export async function uploadGuestIdDocument(guestKey: string, file: File): Promise<string> {
  const storage = requireStorage();
  const safeName = file.name.replace(/[^a-zA-Z0-9._-]/g, '_');
  const storageRef = ref(storage, `guest-ids/${guestKey}/${Date.now()}_${safeName}`);
  const result = await uploadBytes(storageRef, file);
  return getDownloadURL(result.ref);
}
