import React, { useMemo, useState } from 'react';
import {
  ChevronLeft,
  ChevronRight,
  ChevronDown,
  Plus,
  Zap,
  Search,
  Download,
  LogIn,
  LogOut,
  BedDouble,
  CalendarCheck,
  ChevronsDownUp,
  ChevronsUpDown,
  Wrench,
  AlertCircle,
  Loader2,
  Ban,
  X,
} from 'lucide-react';
import {
  Booking,
  BookingPaymentMethod,
  GuestCRM,
  MaintenanceTicket,
  RoomCategory,
  RoomUnit,
} from '../../types';
import {
  addDaysISO,
  diffNights,
  doesRoomBelongToCategory,
  exportBookingsToCSV,
  formatShortDate,
  getBookingOccupiedRoomKeys,
  getBookingRoomAllocations,
  getBookingRoomDisplayLabel,
  getTodayISO,
  isBookingOccupyingDate,
  isQuickHoldBooking,
  isRoomMatch,
  parseISODate,
  resolveBookingDatesISO,
  toISODate,
} from '../../utils/bookingUtils';
import {
  cancelBookingAtomic,
  checkInBookingInFirestore,
  checkOutBookingInFirestore,
  createQuickBookingAtomic,
  createReservationAtomic,
  editReservationAtomic,
  moveBookingRoomAtomic,
  recordBookingPaymentAtomic,
  releaseQuickHoldAtomic,
  updateBookingFieldsInFirestore,
} from '../../services/bookingsService';
import { useAuth } from '../../context/AuthContext';
import { resolveDynamicCategoryNames } from '../rooms/categorySafetyUtils';
import QuickBookingModal from './QuickBookingModal';
import NewReservationModal from './NewReservationModal';
import GuestDetailsDrawer from './GuestDetailsDrawer';
import RecordPaymentModal from './RecordPaymentModal';
import PrintableInvoiceVoucherModal from './PrintableInvoiceVoucherModal';
import WhatsAppDispatchModal from './WhatsAppDispatchModal';
import AIBookingAssistantPanel from './AIBookingAssistantPanel';
import type { ConfirmActionResponse } from '../../services/aiAssistantService';

type CalendarRangeMode = '7' | '14' | '30' | 'month';
type CalendarStatusFilter =
  | 'All'
  | 'Confirmed'
  | 'Checked-in'
  | 'Pending'
  | 'Quick Hold'
  | 'Maintenance';

interface BookingCalendarViewProps {
  bookings: Booking[];
  rooms: RoomUnit[];
  categories?: RoomCategory[];
  guests: GuestCRM[];
  maintenanceTickets?: MaintenanceTicket[];
  loading?: boolean;
  errorMsg?: string | null;
  onNavigateTab?: (tab: string) => void;
  triggerToast: (msg: string) => void;
}

export default function BookingCalendarView({
  bookings,
  rooms,
  categories,
  guests,
  maintenanceTickets = [],
  loading = false,
  errorMsg = null,
  onNavigateTab,
  triggerToast,
}: BookingCalendarViewProps) {
  const { firestoreStatus, hasPermission, staffProfile, user, role, accountStatus } = useAuth();
  const canManageBookings = hasPermission('manage_bookings');
  const canExportReports = hasPermission('export_reports') || canManageBookings;

  const todayISO = getTodayISO();
  const staffActor =
    staffProfile?.fullName ||
    user?.displayName ||
    user?.email?.split('@')[0] ||
    'Front Desk';

  // Calendar range & filter state
  const [rangeMode, setRangeMode] = useState<CalendarRangeMode>('14');
  const [anchorDateISO, setAnchorDateISO] = useState<string>(() => addDaysISO(todayISO, -1));
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [categoryFilter, setCategoryFilter] = useState<string>('All');
  const [statusFilter, setStatusFilter] = useState<CalendarStatusFilter>('All');
  const [collapsedCategories, setCollapsedCategories] = useState<Record<string, boolean>>({});
  const [selectedBookingId, setSelectedBookingId] = useState<string | null>(null);

  // Modals
  const [quickBookingTarget, setQuickBookingTarget] = useState<{
    room?: RoomUnit | null;
    categoryName?: string | null;
    checkInISO?: string | null;
  } | null>(null);
  const [showReservationModal, setShowReservationModal] = useState(false);
  const [editingBooking, setEditingBooking] = useState<Booking | null>(null);
  const [paymentModalBooking, setPaymentModalBooking] = useState<Booking | null>(null);
  const [invoiceModalState, setInvoiceModalState] = useState<{
    booking: Booking;
    mode: 'invoice' | 'voucher';
  } | null>(null);
  const [whatsappModalBooking, setWhatsappModalBooking] = useState<Booking | null>(null);
  const [cancelConfirmBooking, setCancelConfirmBooking] = useState<Booking | null>(null);
  const [cancelling, setCancelling] = useState(false);

  // Guard writes
  const ensureFirestoreWritable = (
    action: 'manage_bookings' | 'checkin_checkout' = 'manage_bookings'
  ) => {
    if (!hasPermission(action)) {
      throw new Error('Your staff role does not have permission to perform this reservation action.');
    }
    if (firestoreStatus === 'permission-denied') {
      throw new Error('Active staff permissions required in Cloud Firestore before saving changes.');
    }
  };

  // Compute window start & day columns
  const { windowStartISO, days, monthTitle } = useMemo(() => {
    const anchor = parseISODate(anchorDateISO);
    if (rangeMode === 'month') {
      const firstOfMonth = new Date(anchor.getFullYear(), anchor.getMonth(), 1, 12, 0, 0);
      const lastOfMonth = new Date(anchor.getFullYear(), anchor.getMonth() + 1, 0, 12, 0, 0);
      const totalDays = lastOfMonth.getDate();
      const startISO = toISODate(firstOfMonth);
      const cols = Array.from({ length: totalDays }, (_, idx) => {
        const iso = addDaysISO(startISO, idx);
        const d = parseISODate(iso);
        return {
          iso,
          dayName: d.toLocaleDateString('en-IN', { weekday: 'short' }).toUpperCase(),
          dayNum: d.toLocaleDateString('en-IN', { day: '2-digit' }),
          monthShort: d.toLocaleDateString('en-IN', { month: 'short' }),
          isToday: iso === todayISO,
          isWeekend: d.getDay() === 0 || d.getDay() === 6,
        };
      });
      return {
        windowStartISO: startISO,
        days: cols,
        monthTitle: firstOfMonth.toLocaleDateString('en-IN', {
          month: 'long',
          year: 'numeric',
        }),
      };
    }

    const numDays = Number(rangeMode);
    const cols = Array.from({ length: numDays }, (_, idx) => {
      const iso = addDaysISO(anchorDateISO, idx);
      const d = parseISODate(iso);
      return {
        iso,
        dayName: d.toLocaleDateString('en-IN', { weekday: 'short' }).toUpperCase(),
        dayNum: d.toLocaleDateString('en-IN', { day: '2-digit' }),
        monthShort: d.toLocaleDateString('en-IN', { month: 'short' }),
        isToday: iso === todayISO,
        isWeekend: d.getDay() === 0 || d.getDay() === 6,
      };
    });

    const midDate = parseISODate(addDaysISO(anchorDateISO, Math.floor(numDays / 2)));
    return {
      windowStartISO: anchorDateISO,
      days: cols,
      monthTitle: midDate.toLocaleDateString('en-IN', {
        month: 'long',
        year: 'numeric',
      }),
    };
  }, [anchorDateISO, rangeMode, todayISO]);

  const endWindowExclusiveISO = addDaysISO(windowStartISO, days.length);
  const colMinWidthPx = rangeMode === '7' ? 128 : rangeMode === '14' ? 92 : 68;

  // Navigation shifts
  const handleShiftPeriod = (direction: -1 | 1) => {
    const anchor = parseISODate(anchorDateISO);
    if (rangeMode === 'month') {
      const shifted = new Date(anchor.getFullYear(), anchor.getMonth() + direction, 1, 12, 0, 0);
      setAnchorDateISO(toISODate(shifted));
      return;
    }
    const delta = Number(rangeMode) * direction;
    setAnchorDateISO((prev) => addDaysISO(prev, delta));
  };

  const handleJumpToday = () => {
    if (rangeMode === 'month') {
      const d = parseISODate(todayISO);
      setAnchorDateISO(toISODate(new Date(d.getFullYear(), d.getMonth(), 1, 12, 0, 0)));
    } else {
      setAnchorDateISO(addDaysISO(todayISO, -1));
    }
  };

  // KPIs strictly from live Firestore bookings & rooms
  const kpis = useMemo(() => {
    const activeBookings = bookings.filter((b) => b.bookingStatus !== 'Cancelled');
    const arrivalsToday = activeBookings.filter(
      (b) => resolveBookingDatesISO(b).checkInISO === todayISO
    ).length;
    const departuresToday = activeBookings.filter(
      (b) => resolveBookingDatesISO(b).checkOutISO === todayISO
    ).length;

    const occupiedTodaySet = new Set<string>();
    activeBookings.forEach((b) => {
      if (isBookingOccupyingDate(b, todayISO)) {
        getBookingOccupiedRoomKeys(b).forEach((key) => occupiedTodaySet.add(key));
      }
    });

    const totalRoomsCount = rooms.length;
    const maintenanceRoomsToday = rooms.filter((r) => r.status === 'Maintenance').length;
    const matchedPhysicalOccupiedCount = rooms.filter((r) =>
      activeBookings.some((b) => isRoomMatch(b, r) && isBookingOccupyingDate(b, todayISO))
    ).length;
    const occupiedCount =
      totalRoomsCount > 0
        ? Math.min(totalRoomsCount, Math.max(matchedPhysicalOccupiedCount, occupiedTodaySet.size))
        : 0;
    const occupancyPct =
      totalRoomsCount > 0 ? Math.round((occupiedCount / totalRoomsCount) * 100) : 0;

    // Available rooms ready for today (not occupied today and not Maintenance)
    const availableCount = rooms.filter((r) => {
      if (r.status === 'Maintenance') return false;
      const isOccupiedByBooking = activeBookings.some(
        (b) => isRoomMatch(b, r) && isBookingOccupyingDate(b, todayISO)
      );
      return !isOccupiedByBooking;
    }).length;

    const todayObj = parseISODate(todayISO);
    const todayFormatted = todayObj.toLocaleDateString('en-IN', {
      day: '2-digit',
      month: 'short',
    });

    return {
      arrivalsToday,
      departuresToday,
      occupiedCount,
      totalRoomsCount,
      maintenanceRoomsToday,
      occupancyPct,
      availableCount,
      todayFormatted,
    };
  }, [bookings, rooms, todayISO]);

  // Open maintenance tickets per room lookup
  const openMaintenanceByRoom = useMemo(() => {
    const map = new Map<string, MaintenanceTicket>();
    maintenanceTickets
      .filter((t) => t.status !== 'Closed' && t.status !== 'Resolved')
      .forEach((t) => {
        const key = t.roomNumber.trim().toLowerCase();
        if (!map.has(key)) map.set(key, t);
      });
    return map;
  }, [maintenanceTickets]);

  const getRoomMaintenanceTicket = (room: RoomUnit): MaintenanceTicket | undefined => {
    return (
      openMaintenanceByRoom.get(room.roomName.trim().toLowerCase()) ||
      openMaintenanceByRoom.get(room.roomNumber.trim().toLowerCase())
    );
  };

  // Dynamic category list combining Firestore categories + any uncategorized room category names
  const categoryGroups = useMemo(() => {
    const names = resolveDynamicCategoryNames(categories);
    const orderedNames = [...names];
    rooms.forEach((r) => {
      if (
        r.categoryName &&
        !orderedNames.some((n) => n.toLowerCase() === r.categoryName.toLowerCase())
      ) {
        orderedNames.push(r.categoryName);
      }
    });

    const q = searchQuery.trim().toLowerCase();

    return orderedNames
      .filter(
        (catName) =>
          categoryFilter === 'All' ||
          catName.trim().toLowerCase() === categoryFilter.trim().toLowerCase()
      )
      .map((catName) => {
        const catMeta = categories?.find(
          (c) => c.name.trim().toLowerCase() === catName.trim().toLowerCase()
        );
        const catRooms = rooms.filter((r) =>
          doesRoomBelongToCategory(r, catName, catMeta?.id)
        );

        // Filter child rooms when search or Maintenance status filter is active
        const visibleRooms = catRooms.filter((room) => {
          const maintTicket = getRoomMaintenanceTicket(room);
          const isMaintRoom =
            room.status === 'Maintenance' ||
            room.status === 'Deep Clean' ||
            Boolean(maintTicket?.isRoomBlocked);

          if (statusFilter === 'Maintenance' && !isMaintRoom) {
            return false;
          }

          if (q) {
            const roomHit =
              room.roomName.toLowerCase().includes(q) ||
              room.roomNumber.toLowerCase().includes(q) ||
              catName.toLowerCase().includes(q);
            const roomHasMatchingBooking = bookings.some((b) => {
              if (b.bookingStatus === 'Cancelled') return false;
              if (!isRoomMatch(b, room)) return false;
              return (
                b.guestName.toLowerCase().includes(q) ||
                (b.bookingCode || b.id).toLowerCase().includes(q) ||
                (b.guestPhone || '').toLowerCase().includes(q)
              );
            });
            if (!roomHit && !roomHasMatchingBooking) return false;
          }

          return true;
        });

        // Count occupied today in this category (for the 2/4 pill badge)
        const occupiedTodayInCat = catRooms.filter((r) =>
          bookings.some(
            (b) =>
              b.bookingStatus !== 'Cancelled' &&
              isRoomMatch(b, r) &&
              isBookingOccupyingDate(b, todayISO)
          )
        ).length;

        return {
          categoryName: catName,
          categoryId: catMeta?.id || catName,
          allRooms: catRooms,
          visibleRooms,
          occupiedTodayCount: occupiedTodayInCat,
        };
      })
      .filter((group) => {
        if (q || statusFilter === 'Maintenance') {
          return group.visibleRooms.length > 0;
        }
        return true;
      });
  }, [
    categories,
    rooms,
    bookings,
    categoryFilter,
    statusFilter,
    searchQuery,
    todayISO,
    openMaintenanceByRoom,
  ]);

  // Bookings filtered by Search + Status filter for grid bars & CSV export
  const filteredBookings = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return bookings.filter((b) => {
      if (b.bookingStatus === 'Cancelled') return false;
      if (categoryFilter !== 'All') {
        const catTarget = categoryFilter.trim().toLowerCase();
        const matchesCat =
          b.roomCategory.trim().toLowerCase() === catTarget ||
          getBookingRoomAllocations(b).some(
            (a) => (a.categoryName || '').trim().toLowerCase() === catTarget
          );
        if (!matchesCat) return false;
      }
      if (statusFilter === 'Quick Hold') {
        if (!isQuickHoldBooking(b)) return false;
      } else if (statusFilter === 'Pending') {
        if (b.bookingStatus !== 'Pending' || isQuickHoldBooking(b)) return false;
      } else if (statusFilter === 'Confirmed' || statusFilter === 'Checked-in') {
        if (b.bookingStatus !== statusFilter) return false;
      } else if (statusFilter === 'Maintenance') {
        return false;
      }

      if (q) {
        const allocMatch = getBookingRoomAllocations(b).some(
          (a) =>
            (a.roomName || '').toLowerCase().includes(q) ||
            (a.roomNumber || '').toLowerCase().includes(q) ||
            (a.categoryName || '').toLowerCase().includes(q)
        );
        const hit =
          b.guestName.toLowerCase().includes(q) ||
          (b.bookingCode || b.id).toLowerCase().includes(q) ||
          b.roomNumber.toLowerCase().includes(q) ||
          (b.guestPhone || '').toLowerCase().includes(q) ||
          allocMatch;
        if (!hit) return false;
      }
      return true;
    });
  }, [bookings, categoryFilter, statusFilter, searchQuery]);

  const selectedBooking = useMemo(
    () => bookings.find((b) => b.id === selectedBookingId) || null,
    [bookings, selectedBookingId]
  );

  const allExpanded = useMemo(
    () => categoryGroups.every((g) => !collapsedCategories[g.categoryName]),
    [categoryGroups, collapsedCategories]
  );

  const handleToggleAllCategories = () => {
    if (allExpanded) {
      const next: Record<string, boolean> = {};
      categoryGroups.forEach((g) => {
        next[g.categoryName] = true;
      });
      setCollapsedCategories(next);
    } else {
      setCollapsedCategories({});
    }
  };

  // Action handlers
  const handleCreateQuickBooking = async (params: {
    guestOrNote: string;
    rooms: RoomUnit[];
    checkInISO: string;
    checkOutISO: string;
  }) => {
    ensureFirestoreWritable('manage_bookings');
    const saved = await createQuickBookingAtomic({
      guestOrNote: params.guestOrNote,
      rooms: params.rooms,
      checkInISO: params.checkInISO,
      checkOutISO: params.checkOutISO,
      createdBy: staffActor,
    });
    setSelectedBookingId(saved.id);
    triggerToast(
      `Quick Hold ${saved.bookingCode || saved.id} saved for ${
        params.rooms.length > 1
          ? `${params.rooms.length} rooms (${params.rooms.map((r) => r.roomName).join(', ')})`
          : saved.roomNumber
      } (${formatShortDate(params.checkInISO)} – ${formatShortDate(params.checkOutISO)}).`
    );
    return saved;
  };

  const handleSubmitFullReservation = async (
    booking: Booking,
    allocatedRooms: RoomUnit[],
    sendWhatsApp: boolean
  ) => {
    ensureFirestoreWritable('manage_bookings');
    const roomsLabel =
      allocatedRooms.length > 1
        ? `${allocatedRooms.length} rooms`
        : allocatedRooms[0]?.roomName || booking.roomNumber;
    if (editingBooking) {
      const wasQuick = isQuickHoldBooking(editingBooking);
      const saved = await editReservationAtomic(
        booking,
        allocatedRooms,
        staffActor,
        wasQuick
          ? `Quick Hold completed with full guest details (${roomsLabel})`
          : `Reservation updated from Booking Calendar (${roomsLabel})`
      );
      setSelectedBookingId(saved.id);
      triggerToast(
        wasQuick
          ? `Completed Quick Hold ${saved.bookingCode || saved.id} for ${saved.guestName}`
          : `Updated reservation ${saved.bookingCode || saved.id} for ${saved.guestName}`
      );
      setEditingBooking(null);
    } else {
      const saved = await createReservationAtomic(booking, allocatedRooms);
      setSelectedBookingId(saved.id);
      triggerToast(`Confirmed ${saved.bookingCode || saved.id} · ${saved.roomNumber}`);
      if (sendWhatsApp) {
        setWhatsappModalBooking(saved);
      }
    }
  };

  const handleCheckIn = async (booking: Booking) => {
    try {
      ensureFirestoreWritable('checkin_checkout');
      await checkInBookingInFirestore(booking);
      triggerToast(`Checked in ${booking.guestName} to ${booking.roomNumber}`);
    } catch (err) {
      triggerToast(err instanceof Error ? err.message : 'Check-in failed.');
    }
  };

  const handleCheckOut = async (booking: Booking) => {
    try {
      ensureFirestoreWritable('checkin_checkout');
      await checkOutBookingInFirestore(booking);
      triggerToast(
        `Checked out ${booking.guestName} · ${booking.roomNumber} queued for Housekeeping turnover.`
      );
    } catch (err) {
      triggerToast(err instanceof Error ? err.message : 'Check-out failed.');
    }
  };

  const handleConfirmPending = async (booking: Booking) => {
    try {
      ensureFirestoreWritable();
      await updateBookingFieldsInFirestore(booking.id, { bookingStatus: 'Confirmed' });
      triggerToast(`Reservation ${booking.bookingCode || booking.id} confirmed.`);
    } catch (err) {
      triggerToast(err instanceof Error ? err.message : 'Unable to confirm booking.');
    }
  };

  const handleReleaseRoom = async (booking: Booking) => {
    ensureFirestoreWritable();
    await releaseQuickHoldAtomic(booking, staffActor);
    setSelectedBookingId(null);
    triggerToast(`Released ${booking.roomNumber} from Quick Hold ${booking.bookingCode || booking.id}.`);
  };

  const handleRequestCancel = async (booking: Booking) => {
    if (!canManageBookings) {
      triggerToast('Your staff role does not allow cancelling bookings.');
      return;
    }
    setCancelConfirmBooking(booking);
  };

  const executeCancelBooking = async () => {
    if (!cancelConfirmBooking) return;
    setCancelling(true);
    try {
      ensureFirestoreWritable();
      await cancelBookingAtomic(cancelConfirmBooking);
      triggerToast(
        `Cancelled ${cancelConfirmBooking.bookingCode || cancelConfirmBooking.id}`
      );
      if (selectedBookingId === cancelConfirmBooking.id) {
        setSelectedBookingId(null);
      }
      setCancelConfirmBooking(null);
    } catch (err) {
      triggerToast(err instanceof Error ? err.message : 'Unable to cancel booking.');
    } finally {
      setCancelling(false);
    }
  };

  const handleMoveRoom = async (booking: Booking, targetRoom: RoomUnit) => {
    ensureFirestoreWritable();
    await moveBookingRoomAtomic(booking, targetRoom);
    triggerToast(`Moved ${booking.guestName} to ${targetRoom.roomName}`);
  };

  const handleRecordPayment = async (
    booking: Booking,
    amount: number,
    method: BookingPaymentMethod,
    referenceId: string
  ) => {
    ensureFirestoreWritable();
    await recordBookingPaymentAtomic(booking, amount, method, referenceId);
    triggerToast(`Recorded ₹${amount.toLocaleString('en-IN')} payment for ${booking.guestName}`);
  };

  const handleUpdateNotes = async (booking: Booking, noteText: string) => {
    ensureFirestoreWritable();
    await updateBookingFieldsInFirestore(booking.id, {
      conciergeRequest: noteText,
      notes: [noteText, ...(booking.notes || []).slice(1)],
    });
    triggerToast(`Updated notes for ${booking.guestName}`);
  };

  const handleAttachIdDocument = async (booking: Booking, downloadUrl: string) => {
    ensureFirestoreWritable();
    await updateBookingFieldsInFirestore(booking.id, {
      idDocumentUrl: downloadUrl,
      idVerificationStatus: 'Verified',
    });
    triggerToast(`ID scan saved for ${booking.guestName}`);
  };

  const getBookingBarClasses = (b: Booking, isSelected: boolean) => {
    const ring = isSelected ? 'ring-2 ring-[#004B38] ring-offset-1' : '';
    if (isQuickHoldBooking(b)) {
      return `bg-[#FFF7ED] text-[#9A3412] border border-dashed border-[#FB923C] ${ring}`;
    }
    if (b.bookingStatus === 'Checked-in') {
      return `bg-[#004B38] text-white border border-[#003D2E] ${ring}`;
    }
    if (b.bookingStatus === 'Confirmed') {
      return `bg-[#D1FAE5] text-[#065F46] border border-[#6EE7B7] ${ring}`;
    }
    if (b.bookingStatus === 'Pending') {
      return `bg-[#FEF3C7] text-[#92400E] border border-[#FCD34D] ${ring}`;
    }
    return `bg-slate-100 text-slate-600 border border-slate-300 ${ring}`;
  };

  const categoryOptionNames = useMemo(() => {
    const names = resolveDynamicCategoryNames(categories);
    rooms.forEach((r) => {
      if (r.categoryName && !names.some((n) => n.toLowerCase() === r.categoryName.toLowerCase())) {
        names.push(r.categoryName);
      }
    });
    return names;
  }, [categories, rooms]);

  return (
    <div id="booking-calendar-module-root" className="w-full max-w-[1460px] mx-auto font-sans flex flex-col gap-5">
      {errorMsg && firestoreStatus !== 'permission-denied' && (
        <div className="p-3.5 rounded-2xl bg-rose-50 border border-rose-200 text-rose-800 text-xs font-semibold flex items-center gap-2">
          <AlertCircle className="w-4 h-4 shrink-0" />
          <span>{errorMsg}</span>
        </div>
      )}

      {/* TOP HEADER BAR (Stitch Design) */}
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div>
          <div className="flex flex-wrap items-center gap-2.5">
            <h2 className="text-2xl font-extrabold text-[#17221F] tracking-tight">
              Booking Calendar
            </h2>
            {firestoreStatus === 'connected' && (
              <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-[#B7F2DC]/65 text-[#004B38] text-[10px] font-bold">
                <span className="w-1.5 h-1.5 rounded-full bg-emerald-600" />
                Live Firestore Sync
              </span>
            )}
          </div>
          <p className="text-xs text-[#777F7B] font-medium mt-1">
            Visual room-wise booking management for Mykonos Cottage, Tarkarli.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {/* < Month Year > Navigator */}
          <div className="flex items-center bg-white border border-[#E9ECE9] rounded-xl px-1.5 py-1 shadow-2xs">
            <button
              type="button"
              onClick={() => handleShiftPeriod(-1)}
              className="p-1.5 rounded-lg text-[#777F7B] hover:text-[#17221F] hover:bg-[#F7F6F3] cursor-pointer"
              title="Previous period"
            >
              <ChevronLeft className="w-4 h-4" />
            </button>
            <span className="px-3 text-xs font-bold text-[#17221F] whitespace-nowrap min-w-[120px] text-center">
              {monthTitle}
            </span>
            <button
              type="button"
              onClick={() => handleShiftPeriod(1)}
              className="p-1.5 rounded-lg text-[#777F7B] hover:text-[#17221F] hover:bg-[#F7F6F3] cursor-pointer"
              title="Next period"
            >
              <ChevronRight className="w-4 h-4" />
            </button>
          </div>

          <button
            type="button"
            onClick={handleJumpToday}
            className="px-3.5 py-2 rounded-xl bg-white border border-[#E9ECE9] hover:bg-[#F7F6F3] text-xs font-bold text-[#17221F] shadow-2xs cursor-pointer"
          >
            Today
          </button>

          {canManageBookings && (
            <>
              <button
                type="button"
                onClick={() => {
                  setEditingBooking(null);
                  setShowReservationModal(true);
                }}
                className="px-3.5 py-2 rounded-xl bg-white border border-[#E9ECE9] hover:bg-[#F7F6F3] text-xs font-bold text-[#17221F] flex items-center gap-1.5 shadow-2xs cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5 text-[#004B38]" />
                <span>New Reservation</span>
              </button>

              <button
                type="button"
                onClick={() =>
                  setQuickBookingTarget({
                    room: null,
                    categoryName:
                      categoryFilter !== 'All'
                        ? categoryFilter
                        : categoryOptionNames[0] || '',
                    checkInISO: todayISO,
                  })
                }
                className="px-4 py-2 rounded-xl bg-[#004B38] hover:bg-[#003D2E] text-white text-xs font-bold flex items-center gap-1.5 shadow-sm cursor-pointer"
              >
                <Zap className="w-3.5 h-3.5 text-[#B7F2DC]" />
                <span>Quick Booking</span>
              </button>
            </>
          )}
        </div>
      </div>

      {/* 4 KPI SUMMARY CARDS */}
      <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-3.5">
        {/* Card 1: Today's Arrivals */}
        <div className="bg-white rounded-2xl border border-[#E9ECE9] p-4 shadow-2xs flex items-start justify-between gap-3">
          <div>
            <p className="text-[11px] font-semibold text-[#777F7B]">Today&apos;s Arrivals</p>
            <div className="flex items-baseline gap-2 mt-2">
              <span className="text-2xl font-extrabold text-[#17221F] tabular-nums">
                {kpis.arrivalsToday}
              </span>
              <span className="text-[11px] text-[#777F7B] font-medium">
                {kpis.arrivalsToday === 1 ? 'guest checking in today' : 'guests checking in today'}
              </span>
            </div>
          </div>
          <div className="w-9 h-9 rounded-xl bg-[#B7F2DC]/55 text-[#004B38] flex items-center justify-center shrink-0">
            <LogIn className="w-4 h-4" />
          </div>
        </div>

        {/* Card 2: Today's Departures */}
        <div className="bg-white rounded-2xl border border-[#E9ECE9] p-4 shadow-2xs flex items-start justify-between gap-3">
          <div>
            <p className="text-[11px] font-semibold text-[#777F7B]">Today&apos;s Departures</p>
            <div className="flex items-baseline gap-2 mt-2">
              <span className="text-2xl font-extrabold text-[#17221F] tabular-nums">
                {kpis.departuresToday}
              </span>
              <span className="text-[11px] text-[#777F7B] font-medium">
                {kpis.departuresToday === 1 ? 'room due for checkout' : 'rooms due for checkout'}
              </span>
            </div>
          </div>
          <div className="w-9 h-9 rounded-xl bg-amber-50 text-amber-700 border border-amber-200/60 flex items-center justify-center shrink-0">
            <LogOut className="w-4 h-4" />
          </div>
        </div>

        {/* Card 3: Occupied Rooms */}
        <div className="bg-white rounded-2xl border border-[#E9ECE9] p-4 shadow-2xs flex items-start justify-between gap-3">
          <div>
            <p className="text-[11px] font-semibold text-[#777F7B]">Occupied Rooms</p>
            <div className="flex items-baseline gap-2 mt-2">
              <span className="text-2xl font-extrabold text-[#17221F] tabular-nums">
                {kpis.occupiedCount} / {kpis.totalRoomsCount}
              </span>
              <span className="text-[11px] text-[#777F7B] font-medium tabular-nums">
                {kpis.occupancyPct}% occupancy
              </span>
            </div>
          </div>
          <div className="w-9 h-9 rounded-xl bg-[#B7F2DC]/55 text-[#004B38] flex items-center justify-center shrink-0">
            <BedDouble className="w-4 h-4" />
          </div>
        </div>

        {/* Card 4: Available Rooms */}
        <div className="bg-white rounded-2xl border border-[#E9ECE9] p-4 shadow-2xs flex items-start justify-between gap-3">
          <div>
            <p className="text-[11px] font-semibold text-[#777F7B]">Available Rooms</p>
            <div className="flex items-baseline gap-2 mt-2">
              <span className="text-2xl font-extrabold text-[#17221F] tabular-nums">
                {kpis.availableCount}
              </span>
              <span className="text-[11px] text-[#777F7B] font-medium">
                ready for {kpis.todayFormatted}
              </span>
            </div>
          </div>
          <div className="w-9 h-9 rounded-xl bg-emerald-50 text-emerald-700 border border-emerald-200/60 flex items-center justify-center shrink-0">
            <CalendarCheck className="w-4 h-4" />
          </div>
        </div>
      </div>

      {/* FILTER & CONTROLS BAR + STATUS LEGEND */}
      <div className="bg-white rounded-2xl border border-[#E9ECE9] p-4 shadow-2xs flex flex-col gap-3.5">
        <div className="flex flex-wrap items-center justify-between gap-2.5">
          {/* Left: Search, Category, Status, Date */}
          <div className="flex flex-wrap items-center gap-2 flex-1">
            <div className="relative flex-1 min-w-[200px] max-w-xs">
              <Search className="w-3.5 h-3.5 text-[#777F7B] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search guest name, booking ID, or room..."
                className="w-full pl-9 pr-7 py-2 rounded-xl border border-[#E9ECE9] bg-[#F7F6F3]/40 text-xs font-medium text-[#17221F] placeholder-[#777F7B] focus:outline-none focus:border-[#004B38]"
              />
              {searchQuery && (
                <button
                  type="button"
                  onClick={() => setSearchQuery('')}
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 text-[#777F7B] hover:text-[#17221F]"
                  aria-label="Clear search"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              )}
            </div>

            <select
              value={categoryFilter}
              onChange={(e) => setCategoryFilter(e.target.value)}
              className="px-3 py-2 rounded-xl border border-[#E9ECE9] bg-white text-xs font-bold text-[#17221F] focus:outline-none focus:border-[#004B38] cursor-pointer"
            >
              <option value="All">All Categories</option>
              {categoryOptionNames.map((cat) => (
                <option key={cat} value={cat}>
                  {cat}
                </option>
              ))}
            </select>

            <select
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value as CalendarStatusFilter)}
              className="px-3 py-2 rounded-xl border border-[#E9ECE9] bg-white text-xs font-bold text-[#17221F] focus:outline-none focus:border-[#004B38] cursor-pointer"
            >
              <option value="All">All Statuses</option>
              <option value="Confirmed">Confirmed</option>
              <option value="Checked-in">Checked-in</option>
              <option value="Pending">Pending</option>
              <option value="Quick Hold">Quick Hold (Details Pending)</option>
              <option value="Maintenance">Maintenance</option>
            </select>

            <input
              type="date"
              value={anchorDateISO}
              onChange={(e) => {
                if (e.target.value) setAnchorDateISO(e.target.value);
              }}
              aria-label="Jump calendar to date"
              className="px-3 py-1.5 rounded-xl border border-[#E9ECE9] bg-white text-xs font-bold text-[#17221F] focus:outline-none focus:border-[#004B38]"
            />
          </div>

          {/* Right: 7D / 14D / 30D / Month + Collapse All + Export Report */}
          <div className="flex flex-wrap items-center gap-2">
            <div className="flex items-center bg-[#F7F6F3] border border-[#E9ECE9] rounded-xl p-1">
              {(
                [
                  { id: '7', label: '7 Days' },
                  { id: '14', label: '14 Days' },
                  { id: '30', label: '30 Days' },
                  { id: 'month', label: 'Month' },
                ] as const
              ).map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => setRangeMode(opt.id)}
                  className={`px-2.5 py-1 rounded-lg text-[11px] font-bold transition-colors cursor-pointer ${
                    rangeMode === opt.id
                      ? 'bg-white text-[#17221F] shadow-2xs'
                      : 'text-[#777F7B] hover:text-[#17221F]'
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>

            <button
              type="button"
              onClick={handleToggleAllCategories}
              className="px-3 py-2 rounded-xl border border-[#E9ECE9] bg-white hover:bg-[#F7F6F3] text-xs font-bold text-[#17221F] flex items-center gap-1.5 cursor-pointer"
            >
              {allExpanded ? (
                <>
                  <ChevronsDownUp className="w-3.5 h-3.5 text-[#777F7B]" />
                  <span>Collapse All</span>
                </>
              ) : (
                <>
                  <ChevronsUpDown className="w-3.5 h-3.5 text-[#777F7B]" />
                  <span>Expand All</span>
                </>
              )}
            </button>

            {canExportReports && (
              <button
                type="button"
                onClick={() => {
                  exportBookingsToCSV(filteredBookings, 'mykonos-booking-calendar');
                  triggerToast(`Exported ${filteredBookings.length} booking records to CSV.`);
                }}
                className="px-3 py-2 rounded-xl border border-[#E9ECE9] bg-white hover:bg-[#F7F6F3] text-xs font-bold text-[#17221F] flex items-center gap-1.5 cursor-pointer"
              >
                <Download className="w-3.5 h-3.5 text-[#004B38]" />
                <span>Export Report</span>
              </button>
            )}
          </div>
        </div>

        {/* Status Legend + Quick Action Hint */}
        <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-[#E9ECE9]/70 text-[11px]">
          <div className="flex flex-wrap items-center gap-4 font-semibold text-[#5C6460]">
            <span className="flex items-center gap-1.5">
              <span className="w-2.5 h-2.5 rounded-full bg-[#D1FAE5] border border-[#6EE7B7]" />
              Confirmed
            </span>
            <span className="flex items-center gap-1.5">
              <span className="w-2.5 h-2.5 rounded-full bg-[#004B38]" />
              Checked-in
            </span>
            <span className="flex items-center gap-1.5">
              <span className="w-2.5 h-2.5 rounded-full bg-[#FEF3C7] border border-[#F59E0B]" />
              Pending
            </span>
            <span className="flex items-center gap-1.5 text-[#C2410C]">
              <span className="w-2.5 h-2.5 rounded-full bg-[#FFF7ED] border border-dashed border-[#FB923C]" />
              Quick Hold (Details Pending)
            </span>
            <span className="flex items-center gap-1.5">
              <span className="w-2.5 h-2.5 rounded-full bg-[#F1F5F9] border border-[#CBD5E1]" />
              Maintenance
            </span>
          </div>
          <span className="text-[#777F7B] font-medium">
            Click any empty cell to create a Quick Booking · Click any booking bar to inspect or edit
          </span>
        </div>
      </div>

      {/* EMPTY PHYSICAL ROOMS WARNING */}
      {!loading && rooms.length === 0 && (
        <div className="bg-amber-50 border border-amber-200 rounded-2xl p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex items-start gap-2.5 text-xs text-amber-950">
            <AlertCircle className="w-4 h-4 text-amber-700 shrink-0 mt-0.5" />
            <div>
              <p className="font-bold">No physical room or cottage units configured yet</p>
              <p className="text-[11px] text-amber-800 mt-0.5">
                Add physical rooms under your Room Categories in Room Management to unlock room-wise booking holds and availability tracking.
              </p>
            </div>
          </div>
          {onNavigateTab && (
            <button
              type="button"
              onClick={() => onNavigateTab('rooms')}
              className="px-3.5 py-2 rounded-xl bg-[#004B38] text-white text-xs font-bold shrink-0 cursor-pointer"
            >
              Open Room Management
            </button>
          )}
        </div>
      )}

      {/* MAIN CALENDAR + OPTIONAL RIGHT INSPECTOR DRAWER */}
      {loading && rooms.length === 0 && bookings.length === 0 ? (
        <div className="bg-white rounded-2xl border border-[#E9ECE9] p-12 flex flex-col items-center justify-center gap-3 text-center">
          <Loader2 className="w-7 h-7 text-[#004B38] animate-spin" />
          <p className="text-sm font-bold text-[#17221F]">
            Loading Live Room Inventory &amp; Bookings from Firestore...
          </p>
        </div>
      ) : (
        <div className="flex flex-col xl:flex-row gap-5 items-start">
          {/* Hierarchical Room Calendar Matrix */}
          <div className="flex-1 w-full min-w-0 bg-white rounded-2xl border border-[#E9ECE9] shadow-2xs overflow-hidden">
            <div className="overflow-auto max-h-[calc(100vh-280px)]">
              <div
                className="min-w-max"
                style={{
                  width: `${240 + days.length * colMinWidthPx}px`,
                }}
              >
                {/* Sticky Matrix Header */}
                <div className="flex border-b border-[#E9ECE9] bg-white sticky top-0 z-30">
                  <div className="w-[240px] shrink-0 px-4 py-3 border-r border-[#E9ECE9] bg-white sticky left-0 z-40 flex items-center justify-between">
                    <span className="text-xs font-extrabold text-[#17221F]">Room / Category</span>
                    <span className="text-[11px] font-semibold text-[#777F7B] tabular-nums">
                      {rooms.length} {rooms.length === 1 ? 'Unit' : 'Units'}
                    </span>
                  </div>

                  <div className="flex flex-1">
                    {days.map((day) => (
                      <div
                        key={day.iso}
                        style={{ width: `${colMinWidthPx}px` }}
                        className={`shrink-0 py-2.5 px-1 text-center border-r border-[#E9ECE9]/70 flex flex-col items-center justify-center ${
                          day.isToday
                            ? 'bg-[#D1FAE5]/85 text-[#004B38]'
                            : day.isWeekend
                              ? 'bg-[#F7F6F3]/60 text-[#17221F]'
                              : 'bg-white text-[#17221F]'
                        }`}
                      >
                        <span
                          className={`text-[10px] font-bold tracking-wider ${
                            day.isToday ? 'text-[#004B38]' : 'text-[#777F7B]'
                          }`}
                        >
                          {day.dayName}
                        </span>
                        <span className="text-xs font-extrabold mt-0.5 tabular-nums whitespace-nowrap">
                          {day.dayNum} {day.monthShort}
                        </span>
                      </div>
                    ))}
                  </div>
                </div>

                {/* Category Groups + Child Room Rows */}
                {categoryGroups.length === 0 ? (
                  <div className="py-12 px-4 text-center text-xs text-[#777F7B]">
                    No room categories or units match your active filters.
                  </div>
                ) : (
                  categoryGroups.map((group) => {
                    const isCollapsed = Boolean(collapsedCategories[group.categoryName]);

                    return (
                      <React.Fragment key={group.categoryId}>
                        {/* Category Summary Row */}
                        <div className="flex border-b border-[#E9ECE9] bg-[#F7F6F3]/65">
                          <button
                            type="button"
                            onClick={() =>
                              setCollapsedCategories((prev) => ({
                                ...prev,
                                [group.categoryName]: !prev[group.categoryName],
                              }))
                            }
                            className="w-[240px] shrink-0 px-4 py-2.5 border-r border-[#E9ECE9] bg-[#F7F6F3] sticky left-0 z-20 flex items-center justify-between gap-2 text-left hover:bg-[#EFECE6] transition-colors cursor-pointer"
                          >
                            <div className="flex items-center gap-2 min-w-0">
                              {isCollapsed ? (
                                <ChevronRight className="w-3.5 h-3.5 text-[#777F7B] shrink-0" />
                              ) : (
                                <ChevronDown className="w-3.5 h-3.5 text-[#777F7B] shrink-0" />
                              )}
                              <span className="text-xs font-extrabold text-[#17221F] truncate">
                                {group.categoryName}
                              </span>
                            </div>
                            <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-white border border-[#E9ECE9] text-[#5C6460] tabular-nums shrink-0">
                              {group.occupiedTodayCount}/{group.allRooms.length}
                            </span>
                          </button>

                          {/* Per-Day Free Count Cells on Category Row (Clickable -> Quick Booking Workflow B) */}
                          <div className="flex flex-1">
                            {days.map((day) => {
                              const freeCount = group.allRooms.filter((r) => {
                                if (r.status === 'Maintenance') return false;
                                if (
                                  day.iso === todayISO &&
                                  (r.status === 'Deep Clean' || r.status === 'Occupied')
                                ) {
                                  return false;
                                }
                                return !bookings.some(
                                  (b) =>
                                    b.bookingStatus !== 'Cancelled' &&
                                    b.bookingStatus !== 'Checked-out' &&
                                    isRoomMatch(b, r) &&
                                    isBookingOccupyingDate(b, day.iso)
                                );
                              }).length;

                              return (
                                <button
                                  key={day.iso}
                                  type="button"
                                  disabled={!canManageBookings}
                                  onClick={() => {
                                    if (!canManageBookings) return;
                                    setQuickBookingTarget({
                                      room: null,
                                      categoryName: group.categoryName,
                                      checkInISO: day.iso,
                                    });
                                  }}
                                  style={{ width: `${colMinWidthPx}px` }}
                                  title={
                                    group.allRooms.length === 0
                                      ? `No physical units added under ${group.categoryName}`
                                      : `${freeCount} free in ${group.categoryName} on ${day.dayNum} ${day.monthShort} · Click for Quick Booking`
                                  }
                                  className={`shrink-0 py-2.5 text-center text-[11px] font-semibold tabular-nums border-r border-[#E9ECE9]/60 transition-colors ${
                                    day.isToday ? 'bg-[#D1FAE5]/35' : ''
                                  } ${
                                    group.allRooms.length === 0
                                      ? 'text-[#777F7B]/70'
                                      : freeCount === 0
                                        ? 'text-rose-600 font-bold hover:bg-rose-50/70'
                                        : 'text-[#5C6460] hover:bg-[#B7F2DC]/30 hover:text-[#004B38]'
                                  } ${canManageBookings ? 'cursor-pointer' : 'cursor-default'}`}
                                >
                                  {group.allRooms.length === 0 ? '0 units' : `${freeCount} free`}
                                </button>
                              );
                            })}
                          </div>
                        </div>

                        {/* Child Physical Room Rows */}
                        {!isCollapsed &&
                          (group.visibleRooms.length === 0 ? (
                            <div className="flex border-b border-[#E9ECE9] bg-white">
                              <div className="w-[240px] shrink-0 px-4 py-3 border-r border-[#E9ECE9] bg-white sticky left-0 z-20 text-[11px] italic text-[#777F7B] pl-9">
                                No physical rooms added yet
                              </div>
                              <div className="flex-1 py-3 px-4 text-[11px] text-[#777F7B]">
                                Add physical units in Room Management to schedule stays under {group.categoryName}.
                              </div>
                            </div>
                          ) : (
                            group.visibleRooms.map((room) => {
                              const roomBookings = filteredBookings.filter((b) => {
                                if (!isRoomMatch(b, room)) return false;
                                const { checkInISO, checkOutISO } = resolveBookingDatesISO(b);
                                return (
                                  checkInISO < endWindowExclusiveISO &&
                                  checkOutISO > windowStartISO
                                );
                              });

                              const maintTicket = getRoomMaintenanceTicket(room);
                              const showMaintenanceBar =
                                (room.status === 'Maintenance' ||
                                  room.status === 'Deep Clean' ||
                                  Boolean(maintTicket?.isRoomBlocked)) &&
                                (statusFilter === 'All' || statusFilter === 'Maintenance');

                              const statusDotClass =
                                room.status === 'Maintenance'
                                  ? 'bg-slate-400'
                                  : room.status === 'Occupied'
                                    ? 'bg-[#004B38]'
                                    : room.status === 'Deep Clean'
                                      ? 'bg-amber-500'
                                      : 'bg-emerald-500';

                              const todayColIdx = days.findIndex((d) => d.isToday);

                              return (
                                <div
                                  key={room.id}
                                  className="flex border-b border-[#E9ECE9] bg-white hover:bg-[#F7F6F3]/35 transition-colors"
                                >
                                  {/* Sticky Room Info Cell */}
                                  <div className="w-[240px] shrink-0 px-4 py-3 border-r border-[#E9ECE9] bg-white sticky left-0 z-20 flex items-center justify-between gap-2 pl-8">
                                    <div className="flex items-center gap-2 min-w-0">
                                      <span
                                        className={`w-2 h-2 rounded-full shrink-0 ${statusDotClass}`}
                                        title={`Status: ${room.status}`}
                                      />
                                      <span className="text-xs font-bold text-[#17221F] truncate">
                                        {room.roomName}
                                      </span>
                                    </div>
                                    <span className="text-[10px] font-medium text-[#777F7B] truncate max-w-[82px] shrink-0">
                                      #{room.roomNumber}
                                    </span>
                                  </div>

                                  {/* Day Cells + Positioned Continuous Booking Bars */}
                                  <div className="relative flex flex-1 min-h-[54px]">
                                    {days.map((day) => (
                                      <button
                                        key={day.iso}
                                        type="button"
                                        disabled={!canManageBookings}
                                        onClick={() => {
                                          if (!canManageBookings) return;
                                          setQuickBookingTarget({
                                            room,
                                            categoryName: room.categoryName,
                                            checkInISO: day.iso,
                                          });
                                        }}
                                        style={{ width: `${colMinWidthPx}px` }}
                                        title={`Click to Quick Book ${room.roomName} starting ${day.dayNum} ${day.monthShort}`}
                                        className={`shrink-0 h-full border-r border-[#E9ECE9]/60 group relative transition-colors ${
                                          day.isToday
                                            ? 'bg-[#D1FAE5]/18 hover:bg-[#B7F2DC]/35'
                                            : 'hover:bg-[#F7F6F3]'
                                        } ${canManageBookings ? 'cursor-pointer' : 'cursor-default'}`}
                                      >
                                        {canManageBookings && (
                                          <span className="opacity-0 group-hover:opacity-100 absolute inset-0 flex items-center justify-center text-[#004B38] transition-opacity">
                                            <Plus className="w-3.5 h-3.5" />
                                          </span>
                                        )}
                                      </button>
                                    ))}

                                    {/* Maintenance / Servicing Block when room is under Maintenance or blocked */}
                                    {showMaintenanceBar && (
                                      <div
                                        style={{
                                          left: `${(todayColIdx >= 0 ? todayColIdx : 0) * colMinWidthPx + 4}px`,
                                          width: `${colMinWidthPx * 2 - 8}px`,
                                        }}
                                        title={
                                          maintTicket?.title ||
                                          room.maintenanceNote ||
                                          `${room.roomName} (${room.status})`
                                        }
                                        className="absolute top-1.5 bottom-1.5 rounded-lg bg-[#F1F5F9] border border-[#CBD5E1] text-[#475569] px-2.5 py-1 flex flex-col justify-center pointer-events-none z-10 overflow-hidden"
                                      >
                                        <div className="flex items-center justify-between gap-1 text-[10px] font-bold">
                                          <span className="truncate flex items-center gap-1">
                                            <Wrench className="w-2.5 h-2.5 shrink-0" />
                                            {maintTicket?.title || room.maintenanceNote || room.status}
                                          </span>
                                          <span className="text-[9px] font-mono shrink-0">
                                            {maintTicket?.id || room.status}
                                          </span>
                                        </div>
                                        <span className="text-[9px] text-[#64748B] truncate">
                                          {room.status} · Unavailable
                                        </span>
                                      </div>
                                    )}

                                    {/* Booking Blocks */}
                                    {roomBookings.map((b) => {
                                      const { checkInISO, checkOutISO } = resolveBookingDatesISO(b);
                                      const visibleStart =
                                        checkInISO < windowStartISO ? windowStartISO : checkInISO;
                                      const visibleEnd =
                                        checkOutISO > endWindowExclusiveISO
                                          ? endWindowExclusiveISO
                                          : checkOutISO;
                                      const offsetCols = Math.max(
                                        0,
                                        diffNights(windowStartISO, visibleStart)
                                      );
                                      const spanCols = Math.max(
                                        1,
                                        diffNights(visibleStart, visibleEnd)
                                      );
                                      const leftPx = offsetCols * colMinWidthPx + 4;
                                      const widthPx = spanCols * colMinWidthPx - 8;
                                      const isSelected = selectedBookingId === b.id;
                                      const isQuick = isQuickHoldBooking(b);
                                      const displayCode = b.bookingCode
                                        ? b.bookingCode.startsWith('#')
                                          ? b.bookingCode
                                          : `#${b.bookingCode}`
                                        : `#${b.id}`;

                                      const allocCount = getBookingRoomAllocations(b).length;
                                      const barTitle = `${b.guestName} (${displayCode})${allocCount > 1 ? ` · ${getBookingRoomDisplayLabel(b)}` : ''} · ${formatShortDate(checkInISO)} – ${formatShortDate(checkOutISO)}${isQuick ? ' · Details Pending' : ''}`;

                                      return (
                                        <button
                                          key={b.id}
                                          type="button"
                                          onClick={() => setSelectedBookingId(b.id)}
                                          style={{
                                            left: `${leftPx}px`,
                                            width: `${widthPx}px`,
                                          }}
                                          title={barTitle}
                                          className={`absolute top-1.5 bottom-1.5 rounded-lg px-2.5 py-1 flex flex-col justify-center text-left z-10 overflow-hidden shadow-2xs hover:brightness-97 transition-all cursor-pointer ${getBookingBarClasses(
                                            b,
                                            isSelected
                                          )}`}
                                        >
                                          <div className="flex items-center justify-between gap-2 w-full">
                                            <span className="text-[11px] font-bold truncate leading-tight">
                                              {b.guestName}
                                            </span>
                                            {widthPx >= 120 && (
                                              <span className="text-[9px] font-semibold opacity-80 shrink-0 tabular-nums">
                                                {displayCode}
                                              </span>
                                            )}
                                          </div>
                                          <div className="text-[9px] font-medium opacity-85 truncate mt-0.5 tabular-nums">
                                            {formatShortDate(checkInISO)} – {formatShortDate(checkOutISO)}
                                            {isQuick ? ' · Details Pending' : ''}
                                          </div>
                                        </button>
                                      );
                                    })}
                                  </div>
                                </div>
                              );
                            })
                          ))}
                      </React.Fragment>
                    );
                  })
                )}
              </div>
            </div>
          </div>

          {/* Right-Side Guest Details & Quick Hold Inspector Drawer */}
          {selectedBooking && (
            <>
              <div className="hidden xl:block shrink-0">
                <GuestDetailsDrawer
                  booking={selectedBooking}
                  rooms={rooms}
                  allBookings={bookings}
                  onClose={() => setSelectedBookingId(null)}
                  onCheckIn={handleCheckIn}
                  onCheckOut={handleCheckOut}
                  onConfirmPending={handleConfirmPending}
                  onCancelBooking={handleRequestCancel}
                  onReleaseRoom={handleReleaseRoom}
                  onMoveRoom={handleMoveRoom}
                  onOpenPaymentModal={(b) => setPaymentModalBooking(b)}
                  onOpenInvoiceModal={(b, mode = 'invoice') =>
                    setInvoiceModalState({ booking: b, mode })
                  }
                  onSendWhatsApp={(b) => setWhatsappModalBooking(b)}
                  onUpdateNotes={handleUpdateNotes}
                  onAttachIdDocument={handleAttachIdDocument}
                  onEditBooking={(b) => {
                    setEditingBooking(b);
                    setShowReservationModal(true);
                  }}
                  onViewFullGuestCRM={() => onNavigateTab?.('guests')}
                />
              </div>

              {/* Tablet / Mobile slide-over drawer */}
              <div className="xl:hidden fixed inset-0 z-40 bg-[#17221F]/50 backdrop-blur-xs flex justify-end">
                <div className="w-full max-w-md h-full overflow-y-auto p-3 bg-[#F7F6F3]">
                  <GuestDetailsDrawer
                    booking={selectedBooking}
                    rooms={rooms}
                    allBookings={bookings}
                    onClose={() => setSelectedBookingId(null)}
                    onCheckIn={handleCheckIn}
                    onCheckOut={handleCheckOut}
                    onConfirmPending={handleConfirmPending}
                    onCancelBooking={handleRequestCancel}
                    onReleaseRoom={handleReleaseRoom}
                    onMoveRoom={handleMoveRoom}
                    onOpenPaymentModal={(b) => setPaymentModalBooking(b)}
                    onOpenInvoiceModal={(b, mode = 'invoice') =>
                      setInvoiceModalState({ booking: b, mode })
                    }
                    onSendWhatsApp={(b) => setWhatsappModalBooking(b)}
                    onUpdateNotes={handleUpdateNotes}
                    onAttachIdDocument={handleAttachIdDocument}
                    onEditBooking={(b) => {
                      setEditingBooking(b);
                      setShowReservationModal(true);
                    }}
                    onViewFullGuestCRM={() => onNavigateTab?.('guests')}
                  />
                </div>
              </div>
            </>
          )}
        </div>
      )}

      {/* QUICK BOOKING MODAL */}
      {quickBookingTarget && (
        <QuickBookingModal
          rooms={rooms}
          categories={categories}
          existingBookings={bookings}
          prefillRoom={quickBookingTarget.room}
          prefillCategoryName={quickBookingTarget.categoryName}
          prefillCheckInISO={quickBookingTarget.checkInISO}
          createdByLabel={staffActor}
          onClose={() => setQuickBookingTarget(null)}
          onCreateQuickBooking={handleCreateQuickBooking}
        />
      )}

      {/* FULL RESERVATION / EDIT QUICK HOLD DETAILS MODAL */}
      {showReservationModal && (
        <NewReservationModal
          rooms={rooms}
          categories={categories}
          existingBookings={bookings}
          existingGuests={guests}
          editingBooking={editingBooking}
          onClose={() => {
            setShowReservationModal(false);
            setEditingBooking(null);
          }}
          onSubmitBooking={handleSubmitFullReservation}
        />
      )}

      {paymentModalBooking && (
        <RecordPaymentModal
          booking={paymentModalBooking}
          onClose={() => setPaymentModalBooking(null)}
          onConfirmPayment={handleRecordPayment}
        />
      )}

      {invoiceModalState && (
        <PrintableInvoiceVoucherModal
          booking={invoiceModalState.booking}
          initialMode={invoiceModalState.mode}
          onClose={() => setInvoiceModalState(null)}
        />
      )}

      {whatsappModalBooking && (
        <WhatsAppDispatchModal
          booking={whatsappModalBooking}
          onClose={() => setWhatsappModalBooking(null)}
        />
      )}

      {/* Cancel Booking Confirmation Modal */}
      {cancelConfirmBooking && (
        <div className="fixed inset-0 z-50 bg-[#17221F]/60 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl border border-[#E9ECE9] shadow-2xl w-full max-w-md overflow-hidden">
            <div className="bg-rose-700 text-white px-5 py-4 flex items-center justify-between">
              <div className="flex items-center gap-2.5">
                <Ban className="w-4 h-4" />
                <h3 className="text-sm font-bold">Confirm Booking Cancellation</h3>
              </div>
              <button
                type="button"
                onClick={() => setCancelConfirmBooking(null)}
                className="p-1 rounded-lg text-white/80 hover:text-white cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-5 flex flex-col gap-4 text-xs">
              <p className="text-[#17221F] leading-relaxed">
                Are you sure you want to cancel{' '}
                <strong>{cancelConfirmBooking.bookingCode || cancelConfirmBooking.id}</strong> for{' '}
                <strong>{cancelConfirmBooking.guestName}</strong> ({cancelConfirmBooking.roomNumber},{' '}
                {resolveBookingDatesISO(cancelConfirmBooking).checkInISO} to{' '}
                {resolveBookingDatesISO(cancelConfirmBooking).checkOutISO})?
              </p>
              <p className="text-[#777F7B]">
                This immediately frees the room dates in Cloud Firestore.
              </p>
              <div className="flex items-center gap-2.5 pt-2">
                <button
                  type="button"
                  disabled={cancelling}
                  onClick={() => setCancelConfirmBooking(null)}
                  className="flex-1 py-2.5 rounded-xl border border-[#E9ECE9] font-bold text-[#777F7B] hover:bg-[#F7F6F3] cursor-pointer"
                >
                  Keep Booking
                </button>
                <button
                  type="button"
                  disabled={cancelling}
                  onClick={executeCancelBooking}
                  className="flex-1 py-2.5 rounded-xl bg-rose-700 hover:bg-rose-800 text-white font-bold cursor-pointer disabled:opacity-50"
                >
                  {cancelling ? 'Cancelling...' : 'Confirm Cancellation'}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {accountStatus === 'active' && (
        <AIBookingAssistantPanel
          staffName={staffActor}
          staffRole={role}
          onSelectBooking={(bookingId) => {
            setSelectedBookingId(bookingId);
          }}
          onActionConfirmed={(outcome: ConfirmActionResponse) => {
            triggerToast(outcome.message);
            if (outcome.booking?.id && outcome.actionType !== 'cancel_reservation') {
              setSelectedBookingId(outcome.booking.id);
            }
          }}
        />
      )}
    </div>
  );
}
