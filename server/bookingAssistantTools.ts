import crypto from 'node:crypto';
import type {
  Booking,
  BookingRoomAllocation,
  MaintenanceTicket,
  RoomCategory,
  RoomUnit,
} from '../src/types.ts';
import {
  addDaysISO,
  diffNights,
  doesRoomBelongToCategory,
  formatBookingCategorySummary,
  formatBookingRoomSummary,
  formatFullDate,
  formatShortDate,
  getBookingOccupiedRoomKeys,
  getBookingRoomAllocations,
  getBookingRoomIds,
  hasDateOverlap,
  isBookingOccupyingDate,
  isQuickHoldBooking,
  isRoomMatch,
  resolveBookingDatesISO,
  roomToAllocation,
} from '../src/utils/bookingUtils.ts';
import {
  assertStaffPermission,
  type AuthenticatedStaffContext,
  buildFirestoreDocName,
  fsBeginTransaction,
  fsCommitTransaction,
  fsGetDoc,
  fsListCollection,
  fsRollback,
  ServerHttpError,
  staffHasPermission,
  toFirestoreFields,
  type FirestoreRestWrite,
} from './firebaseBridge.ts';

// ------------------------------------------------------------------
// Timezone (Asia/Kolkata) & Validation Helpers
// ------------------------------------------------------------------
export function getKolkataTodayISO(now = new Date()): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kolkata',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(now);
}

export function getKolkataClockContext(now = new Date()): {
  todayISO: string;
  weekday: string;
  dateTimeReadable: string;
} {
  const todayISO = getKolkataTodayISO(now);
  const weekday = new Intl.DateTimeFormat('en-IN', {
    timeZone: 'Asia/Kolkata',
    weekday: 'long',
  }).format(now);
  const dateTimeReadable = new Intl.DateTimeFormat('en-IN', {
    timeZone: 'Asia/Kolkata',
    weekday: 'long',
    year: 'numeric',
    month: 'long',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: true,
  }).format(now);
  return { todayISO, weekday, dateTimeReadable };
}

export function isValidISODate(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  const trimmed = value.trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) return false;
  const [y, m, d] = trimmed.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return (
    dt.getUTCFullYear() === y &&
    dt.getUTCMonth() === m - 1 &&
    dt.getUTCDate() === d
  );
}

function assertValidStayRange(checkInISO: unknown, checkOutISO: unknown): {
  checkInISO: string;
  checkOutISO: string;
  nights: number;
} {
  if (!isValidISODate(checkInISO)) {
    throw new ServerHttpError(
      400,
      'invalid_checkin_date',
      'Check-in date must be a valid calendar date in YYYY-MM-DD format.'
    );
  }
  if (!isValidISODate(checkOutISO)) {
    throw new ServerHttpError(
      400,
      'invalid_checkout_date',
      'Check-out date must be a valid calendar date in YYYY-MM-DD format.'
    );
  }
  const nights = diffNights(checkInISO.trim(), checkOutISO.trim());
  if (nights <= 0) {
    throw new ServerHttpError(
      400,
      'invalid_date_range',
      'Check-out date must be at least 1 night after check-in date.'
    );
  }
  return {
    checkInISO: checkInISO.trim(),
    checkOutISO: checkOutISO.trim(),
    nights,
  };
}

function normalizeLookupText(val: string): string {
  return val.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
}

function stripUndefinedDeep<T>(obj: T): T {
  if (Array.isArray(obj)) {
    return obj.filter((v) => v !== undefined).map((v) => stripUndefinedDeep(v)) as unknown as T;
  }
  if (obj && typeof obj === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(obj as Record<string, unknown>)) {
      if (v === undefined) continue;
      out[k] = stripUndefinedDeep(v);
    }
    return out as T;
  }
  return obj;
}

// ------------------------------------------------------------------
// Live Resort State Loader & Physical Room Availability Engine
// ------------------------------------------------------------------
export interface LiveResortSnapshot {
  todayISO: string;
  rooms: RoomUnit[];
  roomUpdateTimes: Map<string, string | undefined>;
  categories: RoomCategory[];
  bookings: Booking[];
  bookingUpdateTimes: Map<string, string | undefined>;
  maintenanceTickets: MaintenanceTicket[];
}

export interface RequestSnapshotCache {
  rooms?: RoomUnit[];
  roomUpdateTimes?: Map<string, string | undefined>;
  categories?: RoomCategory[];
  bookings?: Booking[];
  bookingUpdateTimes?: Map<string, string | undefined>;
  maintenanceTickets?: MaintenanceTicket[];
  firestoreCalls: number;
  firestoreMs: number;
  cacheHits: number;
}

export function createRequestSnapshotCache(): RequestSnapshotCache {
  return {
    firestoreCalls: 0,
    firestoreMs: 0,
    cacheHits: 0,
  };
}

export async function loadLiveResortSnapshot(
  staff: AuthenticatedStaffContext,
  options: {
    includeBookings?: boolean;
    includeTickets?: boolean;
    cache?: RequestSnapshotCache;
  } = {}
): Promise<LiveResortSnapshot> {
  const { includeBookings = true, includeTickets = false, cache } = options;
  const todayISO = getKolkataTodayISO();
  const t0 = performance.now();

  const needRooms = !cache?.rooms;
  const needCats = !cache?.categories;
  const needBookings = includeBookings && !cache?.bookings;
  const allowTickets =
    includeTickets &&
    staffHasPermission(staff, ['view_maintenance', 'manage_maintenance', 'manage_bookings', 'view_dashboard']);
  const needTickets = allowTickets && !cache?.maintenanceTickets;

  if (cache) {
    if (!needRooms) cache.cacheHits += 1;
    if (!needCats) cache.cacheHits += 1;
    if (includeBookings && !needBookings) cache.cacheHits += 1;
    if (allowTickets && !needTickets) cache.cacheHits += 1;
    cache.firestoreCalls +=
      (needRooms ? 1 : 0) + (needCats ? 1 : 0) + (needBookings ? 1 : 0) + (needTickets ? 1 : 0);
  }

  const [roomDocs, catDocs, bookingDocs, ticketDocs] = await Promise.all([
    needRooms
      ? fsListCollection<RoomUnit & Record<string, unknown>>(staff.idToken, 'rooms')
      : Promise.resolve(null),
    needCats
      ? fsListCollection<RoomCategory & Record<string, unknown>>(staff.idToken, 'roomCategories')
      : Promise.resolve(null),
    needBookings
      ? fsListCollection<Booking & Record<string, unknown>>(staff.idToken, 'bookings')
      : Promise.resolve(null),
    needTickets
      ? fsListCollection<MaintenanceTicket & Record<string, unknown>>(staff.idToken, 'maintenanceTickets').catch(() => [])
      : Promise.resolve(null),
  ]);

  if (cache && (needRooms || needCats || needBookings || needTickets)) {
    cache.firestoreMs += Math.round(performance.now() - t0);
  }

  let rooms: RoomUnit[];
  let roomUpdateTimes: Map<string, string | undefined>;
  if (roomDocs) {
    roomUpdateTimes = new Map<string, string | undefined>();
    rooms = roomDocs
      .map((d) => {
        roomUpdateTimes.set(d.id, d.updateTime);
        return { ...d.data, id: d.id };
      })
      .sort((a, b) => (a.roomNumber || a.roomName).localeCompare(b.roomNumber || b.roomName));
    if (cache) {
      cache.rooms = rooms;
      cache.roomUpdateTimes = roomUpdateTimes;
    }
  } else {
    rooms = cache?.rooms || [];
    roomUpdateTimes = cache?.roomUpdateTimes || new Map();
  }

  let categories: RoomCategory[];
  if (catDocs) {
    categories = catDocs.map((d) => ({ ...d.data, id: d.id }));
    if (cache) cache.categories = categories;
  } else {
    categories = cache?.categories || [];
  }

  let bookings: Booking[];
  let bookingUpdateTimes: Map<string, string | undefined>;
  if (bookingDocs) {
    bookingUpdateTimes = new Map<string, string | undefined>();
    bookings = bookingDocs.map((d) => {
      bookingUpdateTimes.set(d.id, d.updateTime);
      return { ...d.data, id: d.id };
    });
    if (cache) {
      cache.bookings = bookings;
      cache.bookingUpdateTimes = bookingUpdateTimes;
    }
  } else {
    bookings = cache?.bookings || [];
    bookingUpdateTimes = cache?.bookingUpdateTimes || new Map();
  }

  let maintenanceTickets: MaintenanceTicket[];
  if (ticketDocs) {
    maintenanceTickets = ticketDocs.map((d) => ({ ...d.data, id: d.id }));
    if (cache) cache.maintenanceTickets = maintenanceTickets;
  } else {
    maintenanceTickets = cache?.maintenanceTickets || [];
  }

  return {
    todayISO,
    rooms,
    roomUpdateTimes,
    categories,
    bookings,
    bookingUpdateTimes,
    maintenanceTickets,
  };
}

export function findMatchingCategoryName(
  requestedCategory: string,
  categories: RoomCategory[],
  rooms: RoomUnit[]
): { categoryName: string; categoryId?: string } | null {
  const needle = normalizeLookupText(requestedCategory);
  if (!needle) return null;

  const candidates = new Map<string, { categoryName: string; categoryId?: string }>();
  for (const c of categories) {
    if (c.name) candidates.set(c.name.toLowerCase(), { categoryName: c.name, categoryId: c.id });
  }
  for (const r of rooms) {
    if (r.categoryName && !candidates.has(r.categoryName.toLowerCase())) {
      candidates.set(r.categoryName.toLowerCase(), {
        categoryName: r.categoryName,
        categoryId: r.categoryId,
      });
    }
  }

  const all = Array.from(candidates.values());
  // 1. Exact normalized match
  const exact = all.find((c) => normalizeLookupText(c.categoryName) === needle);
  if (exact) return exact;

  // 2. Substring / token match (handles e.g. "Woodpecker" -> "Woodpecker", "Mykonos" -> "Mykonos Cottage", "Alpine Aura Jacuzzi" -> "Alpine Aura (Jacuzzi)", "Standard AC" -> "Standred AC")
  const tokens = needle.split(' ').filter(Boolean);
  const scored = all
    .map((c) => {
      const norm = normalizeLookupText(c.categoryName);
      if (norm.includes(needle) || needle.includes(norm)) {
        return { item: c, score: 100 - Math.abs(norm.length - needle.length) };
      }
      // Fuzzy token overlap + edit tolerance for minor typos (e.g. Standard vs Standred)
      let hits = 0;
      const cTokens = norm.split(' ').filter(Boolean);
      for (const t of tokens) {
        if (
          cTokens.some(
            (ct) => ct === t || ct.startsWith(t.slice(0, 4)) || t.startsWith(ct.slice(0, 4))
          )
        ) {
          hits += 1;
        }
      }
      return { item: c, score: hits > 0 ? hits * 20 - Math.abs(cTokens.length - tokens.length) : 0 };
    })
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score);

  if (scored.length === 0) return null;
  return scored[0].item;
}

export interface RoomAvailabilityEvaluation {
  room: RoomUnit;
  available: boolean;
  reason?: string;
  conflictingBookingCode?: string;
  conflictingGuest?: string;
  conflictingDates?: string;
}

export function evaluateRoomAvailability(
  room: RoomUnit,
  bookings: Booking[],
  checkInISO: string,
  checkOutISO: string,
  todayISO: string,
  options: { excludeBookingId?: string; ownedRoomIds?: string[] } = {}
): RoomAvailabilityEvaluation {
  if (room.status === 'Maintenance') {
    return {
      room,
      available: false,
      reason: room.maintenanceNote
        ? `Under Maintenance (${room.maintenanceNote})`
        : 'Under Maintenance',
    };
  }

  const overlapsToday = checkInISO <= todayISO && checkOutISO > todayISO;
  const isOwned = (options.ownedRoomIds || []).includes(room.id);
  if (
    overlapsToday &&
    !isOwned &&
    (room.status === 'Deep Clean' || room.status === 'Occupied')
  ) {
    return {
      room,
      available: false,
      reason: `Marked "${room.status}" today`,
    };
  }

  const conflict = bookings.find((b) => {
    if (options.excludeBookingId && b.id === options.excludeBookingId) return false;
    if (b.bookingStatus === 'Cancelled' || b.bookingStatus === 'Checked-out') return false;
    if (!isRoomMatch(b, room)) return false;
    const { checkInISO: bStart, checkOutISO: bEnd } = resolveBookingDatesISO(b);
    return hasDateOverlap(checkInISO, checkOutISO, bStart, bEnd);
  });

  if (conflict) {
    const { checkInISO: cIn, checkOutISO: cOut } = resolveBookingDatesISO(conflict);
    const kind = isQuickHoldBooking(conflict) ? 'Quick Hold' : conflict.bookingStatus;
    return {
      room,
      available: false,
      reason: `${kind} (${conflict.bookingCode || conflict.id}) from ${cIn} to ${cOut}`,
      conflictingBookingCode: conflict.bookingCode || conflict.id,
      conflictingGuest: conflict.guestName,
      conflictingDates: `${cIn} to ${cOut}`,
    };
  }

  return { room, available: true };
}

function summarizeRoomForClient(room: RoomUnit) {
  return {
    id: room.id,
    roomNumber: room.roomNumber || room.roomName,
    roomName: room.roomName || room.roomNumber,
    categoryName: room.categoryName,
    categoryId: room.categoryId || '',
    ratePerNight: room.ratePerNight || 0,
    status: room.status,
  };
}

function redactGuestContactIfNeeded(
  booking: Booking,
  allowPII: boolean
): {
  id: string;
  bookingCode: string;
  guestName: string;
  guestPhone?: string;
  guestEmail?: string;
  checkInISO: string;
  checkOutISO: string;
  nights: number;
  bookingStatus: string;
  paymentStatus: string;
  isQuickHold: boolean;
  detailsPending: boolean;
  roomSummary: string;
  categorySummary: string;
  allocations: BookingRoomAllocation[];
  amount: number;
  balanceDue: number;
  arrivalTime?: string;
  checkoutTime?: string;
} {
  const { checkInISO, checkOutISO } = resolveBookingDatesISO(booking);
  const allocs = getBookingRoomAllocations(booking);
  const adv = booking.advancePaid ?? (booking.paymentStatus === 'Paid' ? booking.amount : 0);
  const bal = Math.max(0, booking.balanceDue ?? (booking.amount || 0) - adv);

  return {
    id: booking.id,
    bookingCode: booking.bookingCode || booking.id,
    guestName: booking.guestName,
    ...(allowPII && booking.guestPhone ? { guestPhone: booking.guestPhone } : {}),
    ...(allowPII && booking.guestEmail ? { guestEmail: booking.guestEmail } : {}),
    checkInISO,
    checkOutISO,
    nights: booking.nights || diffNights(checkInISO, checkOutISO),
    bookingStatus: booking.bookingStatus,
    paymentStatus: booking.paymentStatus,
    isQuickHold: isQuickHoldBooking(booking),
    detailsPending: Boolean(booking.detailsPending),
    roomSummary: booking.roomNumber,
    categorySummary: booking.roomCategory || formatBookingCategorySummary(allocs),
    allocations: allocs,
    amount: booking.amount || 0,
    balanceDue: bal,
    ...(booking.arrivalTime ? { arrivalTime: booking.arrivalTime } : {}),
    ...(booking.checkoutTime ? { checkoutTime: booking.checkoutTime } : {}),
  };
}

// ------------------------------------------------------------------
// Pending Action Store (Single-Use Confirmation Gate)
// ------------------------------------------------------------------
export type PendingActionType =
  | 'create_quick_hold'
  | 'update_reservation'
  | 'cancel_reservation';

export interface PendingConfirmationCardData {
  actionId: string;
  actionType: PendingActionType;
  title: string;
  bookingCode?: string;
  bookingId?: string;
  guestName: string;
  checkInISO: string;
  checkOutISO: string;
  nights: number;
  rooms: BookingRoomAllocation[];
  bookingType: string;
  bookingStatus: string;
  paymentStatus: string;
  changeSummary?: string;
  status: 'pending_confirmation' | 'confirmed' | 'cancelled' | 'conflict';
  expiresAtISO: string;
}

interface StoredPendingAction {
  actionId: string;
  uid: string;
  actionType: PendingActionType;
  createdAtMs: number;
  expiresAtMs: number;
  inProgress: boolean;
  executed: boolean;
  card: PendingConfirmationCardData;
  createPayload?: {
    guestOrNote: string;
    checkInISO: string;
    checkOutISO: string;
    roomIds: string[];
  };
  updatePayload?: {
    bookingId: string;
    newCheckInISO: string;
    newCheckOutISO: string;
    roomIds: string[];
    guestName?: string;
    guestPhone?: string;
    guestEmail?: string;
    mealPlan?: Booking['mealPlan'];
    completeQuickHold?: boolean;
    bookingStatus?: Booking['bookingStatus'];
    changeSummary: string;
  };
  cancelPayload?: {
    bookingId: string;
    reason?: string;
  };
}

const ACTION_TTL_MS = 15 * 60 * 1000;
const pendingActionStore = new Map<string, StoredPendingAction>();

function pruneExpiredActions() {
  const now = Date.now();
  for (const [k, v] of pendingActionStore.entries()) {
    if (now > v.expiresAtMs && !v.inProgress) {
      pendingActionStore.delete(k);
    }
  }
}

function registerPendingAction(record: StoredPendingAction): PendingConfirmationCardData {
  pruneExpiredActions();
  pendingActionStore.set(record.actionId, record);
  return record.card;
}

// ------------------------------------------------------------------
// Structured UI Card Types Returned to Frontend
// ------------------------------------------------------------------
export type AssistantResultCard =
  | {
      type: 'availability';
      checkInISO: string;
      checkOutISO: string;
      nights: number;
      requestedCount?: number;
      requestedCategory?: string;
      isEnoughAvailable: boolean;
      availableRooms: ReturnType<typeof summarizeRoomForClient>[];
      unavailableCount: number;
      categoriesSummary: Array<{
        categoryName: string;
        availableCount: number;
        totalUnits: number;
        maintenanceCount: number;
        availableRoomNames: string[];
      }>;
    }
  | {
      type: 'occupancy';
      dateISO: string;
      totalRooms: number;
      occupiedRooms: number;
      availableRooms: number;
      maintenanceRooms: number;
      deepCleanRooms: number;
      occupancyPct: number;
      vacantRoomList: ReturnType<typeof summarizeRoomForClient>[];
    }
  | {
      type: 'reservation_list';
      title: string;
      subtitle: string;
      items: ReturnType<typeof redactGuestContactIfNeeded>[];
    }
  | {
      type: 'maintenance_list';
      title: string;
      rooms: Array<{
        id: string;
        roomName: string;
        categoryName: string;
        status: string;
        note: string;
      }>;
      openTickets: Array<{
        id: string;
        ticketNumber: string;
        roomNumber: string;
        title: string;
        priority: string;
        status: string;
      }>;
    };

export interface ToolExecutionOutcome {
  toolName: string;
  result: Record<string, unknown>;
  cards?: AssistantResultCard[];
  pendingAction?: PendingConfirmationCardData;
}

// ------------------------------------------------------------------
// 10+ Controlled Operational Tools (Called via Gemini Function Calling)
// ------------------------------------------------------------------
export async function executeControlledTool(
  staff: AuthenticatedStaffContext,
  toolName: string,
  rawArgs: Record<string, unknown>,
  snapshotCache?: RequestSnapshotCache
): Promise<ToolExecutionOutcome> {
  const args = rawArgs && typeof rawArgs === 'object' ? rawArgs : {};

  switch (toolName) {
    // 1. checkRoomAvailability
    case 'checkRoomAvailability': {
      assertStaffPermission(
        staff,
        ['manage_bookings', 'view_rooms', 'checkin_checkout', 'view_dashboard'],
        'Your staff role does not have permission to check room availability.'
      );
      const { checkInISO, checkOutISO, nights } = assertValidStayRange(
        args.checkInISO,
        args.checkOutISO
      );
      const snapshot = await loadLiveResortSnapshot(staff, {
        includeBookings: true,
        cache: snapshotCache,
      });
      const requestedCategory =
        typeof args.categoryName === 'string' && args.categoryName.trim()
          ? args.categoryName.trim()
          : undefined;
      const requestedCount =
        typeof args.roomCount === 'number' && Number.isFinite(args.roomCount) && args.roomCount > 0
          ? Math.floor(args.roomCount)
          : undefined;

      let candidateRooms = snapshot.rooms;
      let matchedCategoryName: string | undefined;

      if (requestedCategory) {
        const catMatch = findMatchingCategoryName(
          requestedCategory,
          snapshot.categories,
          snapshot.rooms
        );
        if (!catMatch) {
          const validNames = Array.from(
            new Set([
              ...snapshot.categories.map((c) => c.name),
              ...snapshot.rooms.map((r) => r.categoryName),
            ])
          ).filter(Boolean);
          return {
            toolName,
            result: {
              ok: false,
              error: `Room category "${requestedCategory}" does not exist in ResortDesk.`,
              validCategories: validNames,
            },
          };
        }
        matchedCategoryName = catMatch.categoryName;
        candidateRooms = snapshot.rooms.filter((r) =>
          doesRoomBelongToCategory(r, catMatch.categoryName, catMatch.categoryId)
        );
      }

      if (Array.isArray(args.roomNames) && args.roomNames.length > 0) {
        const wanted = args.roomNames.map((n) => normalizeLookupText(String(n)));
        candidateRooms = candidateRooms.filter((r) =>
          wanted.some(
            (w) =>
              normalizeLookupText(r.roomName) === w ||
              normalizeLookupText(r.roomNumber) === w ||
              normalizeLookupText(r.roomName).includes(w)
          )
        );
      }

      const evals = candidateRooms.map((r) =>
        evaluateRoomAvailability(r, snapshot.bookings, checkInISO, checkOutISO, snapshot.todayISO)
      );
      const availableRooms = evals.filter((e) => e.available).map((e) => summarizeRoomForClient(e.room));
      const unavailableRooms = evals
        .filter((e) => !e.available)
        .map((e) => ({
          ...summarizeRoomForClient(e.room),
          reason: e.reason || 'Unavailable',
        }));

      // Category breakdown for the requested dates (across all physical rooms)
      const allEvals = snapshot.rooms.map((r) =>
        evaluateRoomAvailability(r, snapshot.bookings, checkInISO, checkOutISO, snapshot.todayISO)
      );
      const catNames = Array.from(
        new Set([
          ...snapshot.categories.map((c) => c.name),
          ...snapshot.rooms.map((r) => r.categoryName),
        ])
      ).filter(Boolean);

      const categoriesSummary = catNames.map((catName) => {
        const catObj = snapshot.categories.find(
          (c) => c.name.trim().toLowerCase() === catName.trim().toLowerCase()
        );
        const catEvals = allEvals.filter((e) =>
          doesRoomBelongToCategory(e.room, catName, catObj?.id)
        );
        const availList = catEvals.filter((e) => e.available);
        const maintCount = catEvals.filter((e) => e.room.status === 'Maintenance').length;
        return {
          categoryName: catName,
          availableCount: availList.length,
          totalUnits: catEvals.length,
          maintenanceCount: maintCount,
          availableRoomNames: availList.map((e) => e.room.roomName || e.room.roomNumber),
        };
      });

      const isEnoughAvailable = requestedCount
        ? availableRooms.length >= requestedCount
        : availableRooms.length > 0;

      const card: AssistantResultCard = {
        type: 'availability',
        checkInISO,
        checkOutISO,
        nights,
        requestedCount,
        requestedCategory: matchedCategoryName,
        isEnoughAvailable,
        availableRooms,
        unavailableCount: unavailableRooms.length,
        categoriesSummary: matchedCategoryName
          ? categoriesSummary.filter(
              (c) => c.categoryName.toLowerCase() === matchedCategoryName!.toLowerCase()
            )
          : categoriesSummary,
      };

      return {
        toolName,
        result: {
          ok: true,
          checkInISO,
          checkOutISO,
          nights,
          requestedCategory: matchedCategoryName || 'All Categories',
          requestedCount: requestedCount || null,
          totalCandidatePhysicalUnits: candidateRooms.length,
          availableCount: availableRooms.length,
          isEnoughAvailable,
          availableRooms,
          unavailableRooms,
          categoriesSummary,
        },
        cards: [card],
      };
    }

    // 2. getAvailableRoomsByCategory
    case 'getAvailableRoomsByCategory': {
      return executeControlledTool(
        staff,
        'checkRoomAvailability',
        {
          checkInISO: args.checkInISO,
          checkOutISO: args.checkOutISO,
          categoryName: args.categoryName,
        },
        snapshotCache
      );
    }

    // 3. getTodayArrivals
    case 'getTodayArrivals': {
      assertStaffPermission(
        staff,
        ['manage_bookings', 'checkin_checkout', 'view_dashboard', 'view_billing'],
        'Your staff role does not have permission to view arrivals.'
      );
      const snapshot = await loadLiveResortSnapshot(staff, {
        includeBookings: true,
        cache: snapshotCache,
      });
      const allowPII = staffHasPermission(staff, ['view_guests', 'manage_guests', 'manage_bookings']);
      const arrivals = snapshot.bookings
        .filter((b) => {
          if (b.bookingStatus === 'Cancelled') return false;
          return resolveBookingDatesISO(b).checkInISO === snapshot.todayISO;
        })
        .map((b) => redactGuestContactIfNeeded(b, allowPII));

      return {
        toolName,
        result: {
          ok: true,
          dateISO: snapshot.todayISO,
          count: arrivals.length,
          arrivals,
        },
        cards: [
          {
            type: 'reservation_list',
            title: `Today's Arrivals (${arrivals.length})`,
            subtitle: formatFullDate(snapshot.todayISO),
            items: arrivals,
          },
        ],
      };
    }

    // 4. getTodayDepartures
    case 'getTodayDepartures': {
      assertStaffPermission(
        staff,
        ['manage_bookings', 'checkin_checkout', 'view_dashboard', 'view_billing'],
        'Your staff role does not have permission to view departures.'
      );
      const snapshot = await loadLiveResortSnapshot(staff, {
        includeBookings: true,
        cache: snapshotCache,
      });
      const allowPII = staffHasPermission(staff, ['view_guests', 'manage_guests', 'manage_bookings']);
      const departures = snapshot.bookings
        .filter((b) => {
          if (b.bookingStatus === 'Cancelled') return false;
          return resolveBookingDatesISO(b).checkOutISO === snapshot.todayISO;
        })
        .map((b) => redactGuestContactIfNeeded(b, allowPII));

      return {
        toolName,
        result: {
          ok: true,
          dateISO: snapshot.todayISO,
          count: departures.length,
          departures,
        },
        cards: [
          {
            type: 'reservation_list',
            title: `Today's Departures (${departures.length})`,
            subtitle: formatFullDate(snapshot.todayISO),
            items: departures,
          },
        ],
      };
    }

    // 5. getCurrentOccupancy
    case 'getCurrentOccupancy': {
      assertStaffPermission(
        staff,
        ['manage_bookings', 'view_rooms', 'checkin_checkout', 'view_dashboard', 'view_reports'],
        'Your staff role does not have permission to view property occupancy.'
      );
      const snapshot = await loadLiveResortSnapshot(staff, {
        includeBookings: true,
        cache: snapshotCache,
      });
      const today = snapshot.todayISO;
      const tomorrow = addDaysISO(today, 1);

      const occupiedRoomIds = new Set<string>();
      for (const b of snapshot.bookings) {
        if (b.bookingStatus === 'Cancelled' || b.bookingStatus === 'Checked-out') continue;
        const { checkInISO: bStart, checkOutISO: bEnd } = resolveBookingDatesISO(b);
        if (bStart <= today && today < bEnd) {
          for (const r of snapshot.rooms) {
            if (isRoomMatch(b, r)) occupiedRoomIds.add(r.id);
          }
          getBookingOccupiedRoomKeys(b).forEach((k) => {
            if (snapshot.rooms.some((r) => r.id === k)) occupiedRoomIds.add(k);
          });
        }
      }

      const maintenanceRooms = snapshot.rooms.filter((r) => r.status === 'Maintenance');
      const deepCleanRooms = snapshot.rooms.filter(
        (r) => r.status === 'Deep Clean' && !occupiedRoomIds.has(r.id)
      );
      const vacantRooms = snapshot.rooms.filter((r) =>
        evaluateRoomAvailability(r, snapshot.bookings, today, tomorrow, today).available
      );

      const totalRooms = snapshot.rooms.length;
      const occupiedCount = Math.min(totalRooms, occupiedRoomIds.size);
      const occupancyPct = totalRooms > 0 ? Math.round((occupiedCount / totalRooms) * 100) : 0;

      return {
        toolName,
        result: {
          ok: true,
          dateISO: today,
          totalRooms,
          occupiedRooms: occupiedCount,
          availableRooms: vacantRooms.length,
          maintenanceRoomsCount: maintenanceRooms.length,
          deepCleanRoomsCount: deepCleanRooms.length,
          occupancyPct,
          vacantRooms: vacantRooms.map(summarizeRoomForClient),
          maintenanceRooms: maintenanceRooms.map((r) => ({
            ...summarizeRoomForClient(r),
            maintenanceNote: r.maintenanceNote || '',
          })),
        },
        cards: [
          {
            type: 'occupancy',
            dateISO: today,
            totalRooms,
            occupiedRooms: occupiedCount,
            availableRooms: vacantRooms.length,
            maintenanceRooms: maintenanceRooms.length,
            deepCleanRooms: deepCleanRooms.length,
            occupancyPct,
            vacantRoomList: vacantRooms.map(summarizeRoomForClient),
          },
        ],
      };
    }

    // 6. getPendingReservations
    case 'getPendingReservations': {
      assertStaffPermission(
        staff,
        ['manage_bookings', 'checkin_checkout', 'view_dashboard', 'view_billing'],
        'Your staff role does not have permission to view pending reservations.'
      );
      const snapshot = await loadLiveResortSnapshot(staff, {
        includeBookings: true,
        cache: snapshotCache,
      });
      const allowPII = staffHasPermission(staff, ['view_guests', 'manage_guests', 'manage_bookings']);
      const pending = snapshot.bookings
        .filter((b) => b.bookingStatus === 'Pending' || isQuickHoldBooking(b))
        .filter((b) => b.bookingStatus !== 'Cancelled' && b.bookingStatus !== 'Checked-out')
        .map((b) => redactGuestContactIfNeeded(b, allowPII));

      return {
        toolName,
        result: {
          ok: true,
          count: pending.length,
          pendingReservations: pending,
        },
        cards: [
          {
            type: 'reservation_list',
            title: `Pending & Quick Hold Bookings (${pending.length})`,
            subtitle: 'Awaiting confirmation or guest details',
            items: pending,
          },
        ],
      };
    }

    // 7. createQuickBookingHold (Preview + Confirmation Gate ONLY; never writes directly!)
    case 'createQuickBookingHold': {
      assertStaffPermission(
        staff,
        'manage_bookings',
        'Your staff role does not have permission to create reservations or Quick Holds.'
      );

      const guestOrNote = typeof args.guestOrNote === 'string' ? args.guestOrNote.trim() : '';
      if (!guestOrNote) {
        return {
          toolName,
          result: {
            ok: false,
            needsClarification: true,
            missingField: 'guestOrNote',
            error: 'Guest name or booking note is required to prepare a Quick Booking Hold.',
          },
        };
      }

      if (!isValidISODate(args.checkInISO) || !isValidISODate(args.checkOutISO)) {
        return {
          toolName,
          result: {
            ok: false,
            needsClarification: true,
            missingField: 'dates',
            error: 'Valid check-in and check-out dates are required before preparing a Quick Hold.',
          },
        };
      }
      const { checkInISO, checkOutISO, nights } = assertValidStayRange(
        args.checkInISO,
        args.checkOutISO
      );

      const snapshot = await loadLiveResortSnapshot(staff, {
        includeBookings: true,
        cache: snapshotCache,
      });
      const pickedRooms: RoomUnit[] = [];
      const pickedIds = new Set<string>();
      const allocationErrors: string[] = [];

      // Option A: Explicit physical room IDs
      if (Array.isArray(args.roomIds) && args.roomIds.length > 0) {
        for (const rawId of args.roomIds) {
          const rid = String(rawId || '').trim();
          if (!rid || pickedIds.has(rid)) continue;
          const room = snapshot.rooms.find((r) => r.id === rid);
          if (!room) {
            allocationErrors.push(`Room ID "${rid}" was not found.`);
            continue;
          }
          const ev = evaluateRoomAvailability(
            room,
            snapshot.bookings,
            checkInISO,
            checkOutISO,
            snapshot.todayISO
          );
          if (!ev.available) {
            allocationErrors.push(`${room.roomName} is unavailable (${ev.reason}).`);
            continue;
          }
          pickedIds.add(room.id);
          pickedRooms.push(room);
        }
      }

      // Option B: Explicit physical room names / numbers
      if (Array.isArray(args.roomNames) && args.roomNames.length > 0) {
        for (const rawName of args.roomNames) {
          const needle = normalizeLookupText(String(rawName || ''));
          if (!needle) continue;
          const room = snapshot.rooms.find(
            (r) =>
              normalizeLookupText(r.roomName) === needle ||
              normalizeLookupText(r.roomNumber) === needle ||
              normalizeLookupText(r.roomName).includes(needle)
          );
          if (!room) {
            allocationErrors.push(`Physical room "${String(rawName)}" was not found.`);
            continue;
          }
          if (pickedIds.has(room.id)) continue;
          const ev = evaluateRoomAvailability(
            room,
            snapshot.bookings,
            checkInISO,
            checkOutISO,
            snapshot.todayISO
          );
          if (!ev.available) {
            allocationErrors.push(`${room.roomName} is unavailable (${ev.reason}).`);
            continue;
          }
          pickedIds.add(room.id);
          pickedRooms.push(room);
        }
      }

      // Option C: Category + quantity requests (supports multi-category like "2 Woodpecker and 2 Mykonos")
      const categoryRequests = Array.isArray(args.categoryRequests)
        ? (args.categoryRequests as Array<{ categoryName?: unknown; count?: unknown }>)
        : [];

      if (categoryRequests.length > 0) {
        for (const reqItem of categoryRequests) {
          const rawCat = String(reqItem?.categoryName || '').trim();
          const count = Math.max(1, Math.floor(Number(reqItem?.count) || 1));
          const catMatch = findMatchingCategoryName(rawCat, snapshot.categories, snapshot.rooms);
          if (!catMatch) {
            allocationErrors.push(`Room category "${rawCat}" was not found in Mykonos Cottage inventory.`);
            continue;
          }
          const catRooms = snapshot.rooms.filter((r) =>
            doesRoomBelongToCategory(r, catMatch.categoryName, catMatch.categoryId)
          );
          const availableInCat = catRooms.filter(
            (r) =>
              !pickedIds.has(r.id) &&
              evaluateRoomAvailability(
                r,
                snapshot.bookings,
                checkInISO,
                checkOutISO,
                snapshot.todayISO
              ).available
          );

          if (availableInCat.length < count) {
            const unavailableDetails = catRooms
              .map((r) =>
                evaluateRoomAvailability(
                  r,
                  snapshot.bookings,
                  checkInISO,
                  checkOutISO,
                  snapshot.todayISO
                )
              )
              .filter((e) => !e.available)
              .map((e) => `${e.room.roomName}: ${e.reason}`);

            allocationErrors.push(
              `Requested ${count} ${catMatch.categoryName} unit(s), but only ${availableInCat.length} of ${catRooms.length} unit(s) are free (${unavailableDetails.join('; ') || 'insufficient inventory'}).`
            );
            continue;
          }

          for (const chosen of availableInCat.slice(0, count)) {
            pickedIds.add(chosen.id);
            pickedRooms.push(chosen);
          }
        }
      }

      if (allocationErrors.length > 0) {
        const alternatives = snapshot.rooms
          .filter(
            (r) =>
              evaluateRoomAvailability(
                r,
                snapshot.bookings,
                checkInISO,
                checkOutISO,
                snapshot.todayISO
              ).available
          )
          .map(summarizeRoomForClient);
        return {
          toolName,
          result: {
            ok: false,
            error: allocationErrors.join(' '),
            alternativeAvailableRooms: alternatives,
          },
        };
      }

      if (pickedRooms.length === 0) {
        return {
          toolName,
          result: {
            ok: false,
            needsClarification: true,
            missingField: 'rooms',
            error: 'Please specify which room category/quantity or physical room(s) should be allocated.',
          },
        };
      }

      const allocations = pickedRooms.map(roomToAllocation);
      const actionId = `act-${crypto.randomUUID()}`;
      const now = Date.now();
      const card: PendingConfirmationCardData = {
        actionId,
        actionType: 'create_quick_hold',
        title: `Quick Booking Hold · ${allocations.length} ${allocations.length === 1 ? 'Room' : 'Rooms'}`,
        guestName: guestOrNote.slice(0, 160),
        checkInISO,
        checkOutISO,
        nights,
        rooms: allocations,
        bookingType: 'Quick Hold (Details Pending)',
        bookingStatus: 'Pending',
        paymentStatus: 'Unpaid',
        status: 'pending_confirmation',
        expiresAtISO: new Date(now + ACTION_TTL_MS).toISOString(),
      };

      registerPendingAction({
        actionId,
        uid: staff.uid,
        actionType: 'create_quick_hold',
        createdAtMs: now,
        expiresAtMs: now + ACTION_TTL_MS,
        inProgress: false,
        executed: false,
        card,
        createPayload: {
          guestOrNote: guestOrNote.slice(0, 160),
          checkInISO,
          checkOutISO,
          roomIds: pickedRooms.map((r) => r.id),
        },
      });

      return {
        toolName,
        result: {
          ok: true,
          previewReady: true,
          requiresStaffConfirmation: true,
          actionId,
          guestName: card.guestName,
          checkInISO,
          checkOutISO,
          nights,
          selectedRooms: allocations,
          bookingStatus: 'Pending',
          paymentStatus: 'Unpaid',
          message:
            'Quick Booking preview prepared. Ask the staff member to click Confirm Booking in the confirmation card to save it to Firestore.',
        },
        pendingAction: card,
      };
    }

    // 8. getReservationDetails
    case 'getReservationDetails': {
      assertStaffPermission(
        staff,
        ['manage_bookings', 'checkin_checkout', 'view_guests', 'view_billing', 'view_reports'],
        'Your staff role does not have permission to inspect reservation details.'
      );
      const bookingCodeOrId =
        typeof args.bookingCodeOrId === 'string' ? args.bookingCodeOrId.trim().replace(/^#/, '') : '';
      const guestNameQuery =
        typeof args.guestName === 'string' ? args.guestName.trim().toLowerCase() : '';

      if (!bookingCodeOrId && !guestNameQuery) {
        return {
          toolName,
          result: {
            ok: false,
            needsClarification: true,
            error: 'Please provide a booking ID (e.g. RD-1234) or guest name to look up.',
          },
        };
      }

      const snapshot = await loadLiveResortSnapshot(staff, {
        includeBookings: true,
        cache: snapshotCache,
      });
      const allowPII = staffHasPermission(staff, ['view_guests', 'manage_guests', 'manage_bookings']);

      const matches = snapshot.bookings.filter((b) => {
        if (bookingCodeOrId) {
          const code = (b.bookingCode || '').replace(/^#/, '').toLowerCase();
          const id = b.id.toLowerCase();
          const needle = bookingCodeOrId.toLowerCase();
          if (code === needle || id === needle || code.includes(needle)) return true;
        }
        if (guestNameQuery && b.guestName.toLowerCase().includes(guestNameQuery)) {
          return true;
        }
        return false;
      });

      const formatted = matches.map((b) => redactGuestContactIfNeeded(b, allowPII));

      return {
        toolName,
        result: {
          ok: true,
          matchCount: formatted.length,
          reservations: formatted,
        },
        cards:
          formatted.length > 0
            ? [
                {
                  type: 'reservation_list',
                  title: `Reservation Lookup (${formatted.length})`,
                  subtitle: bookingCodeOrId
                    ? `Query: ${bookingCodeOrId}`
                    : `Guest matching "${args.guestName}"`,
                  items: formatted,
                },
              ]
            : undefined,
      };
    }

    // 9. updateReservation (Preview + Confirmation Gate ONLY; never writes directly!)
    case 'updateReservation': {
      assertStaffPermission(
        staff,
        'manage_bookings',
        'Your staff role does not have permission to modify reservations.'
      );

      const bookingCodeOrId =
        typeof args.bookingCodeOrId === 'string' ? args.bookingCodeOrId.trim().replace(/^#/, '') : '';
      const guestNameQuery =
        typeof args.guestName === 'string' ? args.guestName.trim().toLowerCase() : '';

      const snapshot = await loadLiveResortSnapshot(staff, {
        includeBookings: true,
        cache: snapshotCache,
      });
      let target: Booking | undefined;
      if (bookingCodeOrId) {
        const needle = bookingCodeOrId.toLowerCase();
        target = snapshot.bookings.find(
          (b) =>
            (b.bookingCode || '').replace(/^#/, '').toLowerCase() === needle ||
            b.id.toLowerCase() === needle
        );
      }
      if (!target && guestNameQuery) {
        const guestMatches = snapshot.bookings.filter(
          (b) => b.bookingStatus !== 'Cancelled' && b.guestName.toLowerCase().includes(guestNameQuery)
        );
        if (guestMatches.length === 1) {
          target = guestMatches[0];
        } else if (guestMatches.length > 1) {
          return {
            toolName,
            result: {
              ok: false,
              needsClarification: true,
              error: `Multiple active bookings found for "${args.guestName}". Specify the exact booking code.`,
              candidates: guestMatches.map((b) => ({
                id: b.id,
                bookingCode: b.bookingCode || b.id,
                guestName: b.guestName,
                roomSummary: b.roomNumber,
                dates: resolveBookingDatesISO(b),
              })),
            },
          };
        }
      }

      if (!target) {
        return {
          toolName,
          result: {
            ok: false,
            error: `No reservation found matching "${bookingCodeOrId || args.guestName || ''}".`,
          },
        };
      }
      if (target.bookingStatus === 'Cancelled') {
        return {
          toolName,
          result: {
            ok: false,
            error: `Reservation ${target.bookingCode || target.id} is already Cancelled and cannot be modified.`,
          },
        };
      }

      const prevDates = resolveBookingDatesISO(target);
      const newCheckInISO = isValidISODate(args.newCheckInISO)
        ? String(args.newCheckInISO).trim()
        : prevDates.checkInISO;
      const newCheckOutISO = isValidISODate(args.newCheckOutISO)
        ? String(args.newCheckOutISO).trim()
        : prevDates.checkOutISO;
      const { nights } = assertValidStayRange(newCheckInISO, newCheckOutISO);

      const prevOwnedRoomIds = getBookingRoomIds(target);
      let nextRooms: RoomUnit[] = [];
      const nextRoomIdsSet = new Set<string>();
      const allocationErrors: string[] = [];

      const hasExplicitRoomChange =
        (Array.isArray(args.roomIds) && args.roomIds.length > 0) ||
        (Array.isArray(args.roomNames) && args.roomNames.length > 0) ||
        (Array.isArray(args.categoryRequests) && args.categoryRequests.length > 0);

      if (!hasExplicitRoomChange) {
        nextRooms = snapshot.rooms.filter((r) => prevOwnedRoomIds.includes(r.id));
        if (nextRooms.length === 0) {
          const fallbackRoom = snapshot.rooms.find((r) => isRoomMatch(target!, r));
          if (fallbackRoom) nextRooms = [fallbackRoom];
        }
        for (const r of nextRooms) {
          const ev = evaluateRoomAvailability(
            r,
            snapshot.bookings,
            newCheckInISO,
            newCheckOutISO,
            snapshot.todayISO,
            { excludeBookingId: target.id, ownedRoomIds: prevOwnedRoomIds }
          );
          if (!ev.available) {
            allocationErrors.push(`${r.roomName} has a conflict (${ev.reason}).`);
          }
        }
      } else {
        if (Array.isArray(args.roomIds)) {
          for (const ridRaw of args.roomIds) {
            const rid = String(ridRaw || '').trim();
            const r = snapshot.rooms.find((x) => x.id === rid);
            if (!r) {
              allocationErrors.push(`Room ID "${rid}" not found.`);
              continue;
            }
            if (nextRoomIdsSet.has(r.id)) continue;
            const ev = evaluateRoomAvailability(
              r,
              snapshot.bookings,
              newCheckInISO,
              newCheckOutISO,
              snapshot.todayISO,
              { excludeBookingId: target.id, ownedRoomIds: prevOwnedRoomIds }
            );
            if (!ev.available) {
              allocationErrors.push(`${r.roomName} is unavailable (${ev.reason}).`);
              continue;
            }
            nextRoomIdsSet.add(r.id);
            nextRooms.push(r);
          }
        }
        if (Array.isArray(args.roomNames)) {
          for (const rawName of args.roomNames) {
            const needle = normalizeLookupText(String(rawName || ''));
            const r = snapshot.rooms.find(
              (x) =>
                normalizeLookupText(x.roomName) === needle ||
                normalizeLookupText(x.roomNumber) === needle ||
                normalizeLookupText(x.roomName).includes(needle)
            );
            if (!r) {
              allocationErrors.push(`Room "${String(rawName)}" not found.`);
              continue;
            }
            if (nextRoomIdsSet.has(r.id)) continue;
            const ev = evaluateRoomAvailability(
              r,
              snapshot.bookings,
              newCheckInISO,
              newCheckOutISO,
              snapshot.todayISO,
              { excludeBookingId: target.id, ownedRoomIds: prevOwnedRoomIds }
            );
            if (!ev.available) {
              allocationErrors.push(`${r.roomName} is unavailable (${ev.reason}).`);
              continue;
            }
            nextRoomIdsSet.add(r.id);
            nextRooms.push(r);
          }
        }
        if (Array.isArray(args.categoryRequests)) {
          for (const reqItem of args.categoryRequests as Array<{
            categoryName?: unknown;
            count?: unknown;
          }>) {
            const rawCat = String(reqItem?.categoryName || '').trim();
            const count = Math.max(1, Math.floor(Number(reqItem?.count) || 1));
            const catMatch = findMatchingCategoryName(rawCat, snapshot.categories, snapshot.rooms);
            if (!catMatch) {
              allocationErrors.push(`Category "${rawCat}" not found.`);
              continue;
            }
            const catRooms = snapshot.rooms.filter((r) =>
              doesRoomBelongToCategory(r, catMatch.categoryName, catMatch.categoryId)
            );
            // Prefer keeping currently allocated rooms in this category first
            const sortedCatRooms = [...catRooms].sort((a, b) => {
              const aOwned = prevOwnedRoomIds.includes(a.id) ? 0 : 1;
              const bOwned = prevOwnedRoomIds.includes(b.id) ? 0 : 1;
              return aOwned - bOwned;
            });
            const free = sortedCatRooms.filter(
              (r) =>
                !nextRoomIdsSet.has(r.id) &&
                evaluateRoomAvailability(
                  r,
                  snapshot.bookings,
                  newCheckInISO,
                  newCheckOutISO,
                  snapshot.todayISO,
                  { excludeBookingId: target!.id, ownedRoomIds: prevOwnedRoomIds }
                ).available
            );
            if (free.length < count) {
              allocationErrors.push(
                `Only ${free.length} ${catMatch.categoryName} unit(s) available for ${newCheckInISO} to ${newCheckOutISO} (requested ${count}).`
              );
              continue;
            }
            for (const r of free.slice(0, count)) {
              nextRoomIdsSet.add(r.id);
              nextRooms.push(r);
            }
          }
        }
      }

      if (allocationErrors.length > 0 || nextRooms.length === 0) {
        const alternatives = snapshot.rooms
          .filter(
            (r) =>
              evaluateRoomAvailability(
                r,
                snapshot.bookings,
                newCheckInISO,
                newCheckOutISO,
                snapshot.todayISO,
                { excludeBookingId: target!.id, ownedRoomIds: prevOwnedRoomIds }
              ).available
          )
          .map(summarizeRoomForClient);
        return {
          toolName,
          result: {
            ok: false,
            error:
              allocationErrors.join(' ') || 'No valid physical rooms selected for the updated reservation.',
            alternativeAvailableRooms: alternatives,
          },
        };
      }

      const nextAllocations = nextRooms.map(roomToAllocation);
      const nextGuestName =
        typeof args.newGuestName === 'string' && args.newGuestName.trim()
          ? args.newGuestName.trim().slice(0, 160)
          : target.guestName;
      const nextPhone =
        typeof args.guestPhone === 'string' && args.guestPhone.trim()
          ? args.guestPhone.trim().slice(0, 40)
          : undefined;
      const nextEmail =
        typeof args.guestEmail === 'string' && args.guestEmail.trim()
          ? args.guestEmail.trim().slice(0, 180)
          : undefined;
      const completeQuickHold = Boolean(args.completeQuickHold);
      const nextStatus: Booking['bookingStatus'] =
        completeQuickHold && target.bookingStatus === 'Pending'
          ? 'Confirmed'
          : target.bookingStatus;

      const changes: string[] = [];
      if (newCheckInISO !== prevDates.checkInISO || newCheckOutISO !== prevDates.checkOutISO) {
        changes.push(`Dates: ${prevDates.checkInISO}→${prevDates.checkOutISO} to ${newCheckInISO}→${newCheckOutISO}`);
      }
      if (hasExplicitRoomChange) {
        changes.push(`Rooms: ${nextAllocations.map((a) => a.roomName).join(', ')}`);
      }
      if (completeQuickHold) {
        changes.push('Convert Quick Hold to Confirmed reservation');
      }
      if (nextPhone) changes.push(`Phone: ${nextPhone}`);
      if (nextEmail) changes.push(`Email: ${nextEmail}`);

      const changeSummary = changes.join(' · ') || 'Update reservation details';
      const actionId = `act-${crypto.randomUUID()}`;
      const now = Date.now();
      const card: PendingConfirmationCardData = {
        actionId,
        actionType: 'update_reservation',
        title: `Update Reservation ${target.bookingCode || target.id}`,
        bookingId: target.id,
        bookingCode: target.bookingCode || target.id,
        guestName: nextGuestName,
        checkInISO: newCheckInISO,
        checkOutISO: newCheckOutISO,
        nights,
        rooms: nextAllocations,
        bookingType:
          completeQuickHold || !isQuickHoldBooking(target)
            ? 'Confirmed Reservation'
            : 'Quick Hold (Details Pending)',
        bookingStatus: nextStatus,
        paymentStatus: target.paymentStatus,
        changeSummary,
        status: 'pending_confirmation',
        expiresAtISO: new Date(now + ACTION_TTL_MS).toISOString(),
      };

      registerPendingAction({
        actionId,
        uid: staff.uid,
        actionType: 'update_reservation',
        createdAtMs: now,
        expiresAtMs: now + ACTION_TTL_MS,
        inProgress: false,
        executed: false,
        card,
        updatePayload: {
          bookingId: target.id,
          newCheckInISO,
          newCheckOutISO,
          roomIds: nextRooms.map((r) => r.id),
          guestName: nextGuestName,
          guestPhone: nextPhone,
          guestEmail: nextEmail,
          completeQuickHold,
          bookingStatus: nextStatus,
          changeSummary,
        },
      });

      return {
        toolName,
        result: {
          ok: true,
          previewReady: true,
          requiresStaffConfirmation: true,
          actionId,
          bookingCode: target.bookingCode || target.id,
          changeSummary,
          checkInISO: newCheckInISO,
          checkOutISO: newCheckOutISO,
          nights,
          selectedRooms: nextAllocations,
        },
        pendingAction: card,
      };
    }

    // 10. cancelReservation (Preview + Confirmation Gate ONLY; never writes directly!)
    case 'cancelReservation': {
      assertStaffPermission(
        staff,
        ['manage_bookings', 'delete_records'],
        'Your staff role does not have permission to cancel reservations.'
      );
      const bookingCodeOrId =
        typeof args.bookingCodeOrId === 'string' ? args.bookingCodeOrId.trim().replace(/^#/, '') : '';
      const guestNameQuery =
        typeof args.guestName === 'string' ? args.guestName.trim().toLowerCase() : '';

      const snapshot = await loadLiveResortSnapshot(staff, {
        includeBookings: true,
        cache: snapshotCache,
      });
      let target: Booking | undefined;
      if (bookingCodeOrId) {
        const needle = bookingCodeOrId.toLowerCase();
        target = snapshot.bookings.find(
          (b) =>
            (b.bookingCode || '').replace(/^#/, '').toLowerCase() === needle ||
            b.id.toLowerCase() === needle
        );
      }
      if (!target && guestNameQuery) {
        const matches = snapshot.bookings.filter(
          (b) => b.bookingStatus !== 'Cancelled' && b.guestName.toLowerCase().includes(guestNameQuery)
        );
        if (matches.length === 1) target = matches[0];
        else if (matches.length > 1) {
          return {
            toolName,
            result: {
              ok: false,
              needsClarification: true,
              error: `Multiple active reservations matched "${args.guestName}". Specify the booking code to cancel.`,
              candidates: matches.map((m) => ({
                id: m.id,
                bookingCode: m.bookingCode || m.id,
                guestName: m.guestName,
                roomSummary: m.roomNumber,
              })),
            },
          };
        }
      }

      if (!target) {
        return {
          toolName,
          result: {
            ok: false,
            error: `No reservation found matching "${bookingCodeOrId || args.guestName || ''}".`,
          },
        };
      }
      if (target.bookingStatus === 'Cancelled') {
        return {
          toolName,
          result: {
            ok: false,
            error: `Reservation ${target.bookingCode || target.id} is already Cancelled.`,
          },
        };
      }

      const { checkInISO, checkOutISO } = resolveBookingDatesISO(target);
      const allocs = getBookingRoomAllocations(target);
      const actionId = `act-${crypto.randomUUID()}`;
      const now = Date.now();
      const reason = typeof args.reason === 'string' ? args.reason.trim() : undefined;

      const card: PendingConfirmationCardData = {
        actionId,
        actionType: 'cancel_reservation',
        title: `Cancel Reservation ${target.bookingCode || target.id}`,
        bookingId: target.id,
        bookingCode: target.bookingCode || target.id,
        guestName: target.guestName,
        checkInISO,
        checkOutISO,
        nights: target.nights || diffNights(checkInISO, checkOutISO),
        rooms: allocs,
        bookingType: isQuickHoldBooking(target) ? 'Quick Hold Release' : 'Reservation Cancellation',
        bookingStatus: 'Cancelled (upon confirmation)',
        paymentStatus: target.paymentStatus,
        changeSummary: reason ? `Reason: ${reason}` : 'Release allocated room dates immediately',
        status: 'pending_confirmation',
        expiresAtISO: new Date(now + ACTION_TTL_MS).toISOString(),
      };

      registerPendingAction({
        actionId,
        uid: staff.uid,
        actionType: 'cancel_reservation',
        createdAtMs: now,
        expiresAtMs: now + ACTION_TTL_MS,
        inProgress: false,
        executed: false,
        card,
        cancelPayload: {
          bookingId: target.id,
          reason,
        },
      });

      return {
        toolName,
        result: {
          ok: true,
          previewReady: true,
          requiresStaffConfirmation: true,
          actionId,
          bookingCode: target.bookingCode || target.id,
          guestName: target.guestName,
          rooms: allocs,
          checkInISO,
          checkOutISO,
        },
        pendingAction: card,
      };
    }

    // 11. getMaintenanceRooms
    case 'getMaintenanceRooms': {
      assertStaffPermission(
        staff,
        ['view_rooms', 'manage_bookings', 'view_maintenance', 'manage_maintenance', 'view_dashboard'],
        'Your staff role does not have permission to view maintenance rooms.'
      );
      const snapshot = await loadLiveResortSnapshot(staff, {
        includeBookings: false,
        includeTickets: true,
        cache: snapshotCache,
      });
      const maintRooms = snapshot.rooms
        .filter((r) => r.status === 'Maintenance')
        .map((r) => ({
          id: r.id,
          roomName: r.roomName || r.roomNumber,
          categoryName: r.categoryName,
          status: r.status,
          note: r.maintenanceNote || 'Scheduled Maintenance',
        }));

      const openTickets = snapshot.maintenanceTickets
        .filter((t) => t.status !== 'Resolved')
        .map((t) => ({
          id: t.id,
          ticketNumber: ((t as { ticketNumber?: string }).ticketNumber || t.id),
          roomNumber: t.roomNumber,
          title: t.title,
          priority: t.priority,
          status: t.status,
        }));

      return {
        toolName,
        result: {
          ok: true,
          dateISO: snapshot.todayISO,
          maintenanceRoomsCount: maintRooms.length,
          maintenanceRooms: maintRooms,
          openTicketsCount: openTickets.length,
          openTickets,
        },
        cards: [
          {
            type: 'maintenance_list',
            title: `Maintenance Status (${maintRooms.length} Rooms Blocked)`,
            rooms: maintRooms,
            openTickets,
          },
        ],
      };
    }

    default:
      throw new ServerHttpError(400, 'unknown_tool', `Unknown AI tool requested: ${toolName}`);
  }
}

// ------------------------------------------------------------------
// Trusted Confirmation Endpoint Execution (Revalidates Live Firestore + Atomic Commit)
// ------------------------------------------------------------------
export async function confirmPendingAssistantAction(
  staff: AuthenticatedStaffContext,
  actionId: string
): Promise<{
  ok: boolean;
  actionId: string;
  actionType: PendingActionType;
  booking?: Booking;
  message: string;
}> {
  pruneExpiredActions();
  const cleanActionId = (actionId || '').trim();
  const record = pendingActionStore.get(cleanActionId);

  if (!record) {
    throw new ServerHttpError(
      404,
      'action_not_found',
      'This booking confirmation card has expired or was already completed. Please ask ResortDesk AI again.'
    );
  }
  if (record.uid !== staff.uid) {
    throw new ServerHttpError(
      403,
      'action_owner_mismatch',
      'Only the authenticated staff member who requested this action can confirm it.'
    );
  }
  if (record.executed) {
    throw new ServerHttpError(
      409,
      'duplicate_submission',
      'This booking action has already been confirmed and saved to Firestore.'
    );
  }
  if (record.inProgress) {
    throw new ServerHttpError(
      409,
      'submission_in_progress',
      'This booking confirmation is already being processed.'
    );
  }
  if (Date.now() > record.expiresAtMs) {
    pendingActionStore.delete(cleanActionId);
    throw new ServerHttpError(
      410,
      'action_expired',
      'Confirmation window expired (15 minutes). Please run the availability check again.'
    );
  }

  assertStaffPermission(
    staff,
    'manage_bookings',
    'Your staff account no longer has reservation management permissions.'
  );

  // Lock immediately against double-click race conditions
  record.inProgress = true;
  let txToken: string | null = null;

  try {
    txToken = await fsBeginTransaction(staff.idToken);

    if (record.actionType === 'create_quick_hold' && record.createPayload) {
      const { guestOrNote, checkInISO, checkOutISO, roomIds } = record.createPayload;
      const nights = diffNights(checkInISO, checkOutISO);
      if (nights <= 0) {
        throw new ServerHttpError(400, 'invalid_date_range', 'Invalid stay duration.');
      }

      const snapshot = await loadLiveResortSnapshot(staff, { includeBookings: true });
      const selectedRooms: RoomUnit[] = [];
      for (const rid of roomIds) {
        const room = snapshot.rooms.find((r) => r.id === rid);
        if (!room) {
          throw new ServerHttpError(
            409,
            'room_missing',
            `Room "${rid}" no longer exists in ResortDesk inventory.`
          );
        }
        const ev = evaluateRoomAvailability(
          room,
          snapshot.bookings,
          checkInISO,
          checkOutISO,
          snapshot.todayISO
        );
        if (!ev.available) {
          const alternatives = snapshot.rooms
            .filter(
              (alt) =>
                !roomIds.includes(alt.id) &&
                evaluateRoomAvailability(
                  alt,
                  snapshot.bookings,
                  checkInISO,
                  checkOutISO,
                  snapshot.todayISO
                ).available
            )
            .map(summarizeRoomForClient);
          throw new ServerHttpError(
            409,
            'room_unavailable_on_confirm',
            `${room.roomName} became unavailable (${ev.reason}). Entire allocation cancelled so no partial rooms were booked.`,
            { alternativeAvailableRooms: alternatives }
          );
        }
        selectedRooms.push(room);
      }

      const allocations = selectedRooms.map(roomToAllocation);
      const roomSummary = formatBookingRoomSummary(allocations, 80);
      const categorySummary = formatBookingCategorySummary(allocations, 80);
      const totalRatePerNight = allocations.reduce((s, a) => s + (a.ratePerNight || 0), 0);
      const nowISO = new Date().toISOString();
      const codeDigits = String(Math.floor(1000 + Math.random() * 9000));
      const uniqueBookingId = `bk-qh-${Date.now()}`;
      const initials =
        guestOrNote
          .split(/\s+/)
          .filter(Boolean)
          .map((w) => w[0])
          .join('')
          .toUpperCase()
          .slice(0, 2) || 'QH';

      const newBooking: Booking = stripUndefinedDeep({
        id: uniqueBookingId,
        bookingCode: `RD-${codeDigits}`,
        folioNumber: '',
        guestName: guestOrNote.slice(0, 160),
        guestEmail: '',
        guestPhone: '',
        guestCity: '',
        roomId: selectedRooms[0].id,
        roomIds: selectedRooms.map((r) => r.id),
        roomAllocations: allocations,
        roomNumber: roomSummary,
        roomType: categorySummary || selectedRooms[0].categoryName,
        roomCategory: categorySummary || selectedRooms[0].categoryName,
        startDate: formatShortDate(checkInISO),
        endDate: formatShortDate(checkOutISO),
        checkInDateISO: checkInISO,
        checkOutDateISO: checkOutISO,
        arrivalTime: '02:00 PM',
        checkoutTime: '11:00 AM',
        nights,
        adults: Math.max(2, selectedRooms.length * 2),
        children: 0,
        mealPlan: 'Room Only',
        source: 'Direct Walk-in / Phone',
        amount: 0,
        advancePaid: 0,
        balanceDue: 0,
        bookingStatus: 'Pending',
        paymentStatus: 'Unpaid',
        payments: [],
        avatar: initials,
        membership: 'Quick Hold',
        totalSpend: 0,
        avgDailyRate: totalRatePerNight,
        notes: [guestOrNote],
        quickBookingNote: guestOrNote,
        conciergeRequest: guestOrNote,
        preferences: Array.from(new Set(allocations.map((a) => a.categoryName).filter(Boolean))),
        isQuickHold: true,
        detailsPending: true,
        createdBy: staff.fullName,
        createdAt: nowISO,
        updatedAt: nowISO,
        modificationHistory: [
          {
            timestamp: nowISO,
            actor: `${staff.fullName} (via ResortDesk AI)`,
            summary: `Quick Hold created for ${
              allocations.length > 1
                ? `${allocations.length} rooms (${allocations.map((a) => a.roomName).join(', ')})`
                : allocations[0].roomName
            } (${checkInISO} to ${checkOutISO})`,
          },
        ],
        stayHistory: [],
        invoice: {
          invoiceNumber: '',
          date: formatFullDate(checkInISO),
          items: [],
          subtotal: 0,
          cgst: 0,
          sgst: 0,
          total: 0,
        },
      });

      const writes: FirestoreRestWrite[] = [
        {
          update: {
            name: buildFirestoreDocName('bookings', newBooking.id),
            fields: toFirestoreFields(newBooking as unknown as Record<string, unknown>),
          },
          currentDocument: { exists: false },
        },
      ];

      // Include optimistic precondition touches or check updateTime on every allocated room doc
      for (const room of selectedRooms) {
        const updateTime = snapshot.roomUpdateTimes.get(room.id);
        if (updateTime) {
          writes.push({
            update: {
              name: buildFirestoreDocName('rooms', room.id),
              fields: toFirestoreFields({ status: room.status }),
            },
            updateMask: { fieldPaths: ['status'] },
            currentDocument: { updateTime },
          });
        }
      }

      await fsCommitTransaction(staff.idToken, txToken, writes);
      txToken = null;
      record.executed = true;
      record.card.status = 'confirmed';
      record.card.bookingCode = newBooking.bookingCode;
      record.card.bookingId = newBooking.id;

      return {
        ok: true,
        actionId: cleanActionId,
        actionType: record.actionType,
        booking: newBooking,
        message: `Quick Booking ${newBooking.bookingCode} saved for ${newBooking.guestName} (${allocations
          .map((a) => a.roomName)
          .join(', ')}).`,
      };
    }

    if (record.actionType === 'update_reservation' && record.updatePayload) {
      const p = record.updatePayload;
      const snapshot = await loadLiveResortSnapshot(staff, { includeBookings: true });
      const prevBooking = snapshot.bookings.find((b) => b.id === p.bookingId);
      const prevUpdateTime = snapshot.bookingUpdateTimes.get(p.bookingId);
      if (!prevBooking) {
        throw new ServerHttpError(404, 'booking_not_found', 'Reservation no longer exists.');
      }
      if (prevBooking.bookingStatus === 'Cancelled') {
        throw new ServerHttpError(409, 'booking_cancelled', 'Reservation has already been cancelled.');
      }

      const prevOwnedIds = getBookingRoomIds(prevBooking);
      const nextRooms: RoomUnit[] = [];
      for (const rid of p.roomIds) {
        const room = snapshot.rooms.find((r) => r.id === rid);
        if (!room) {
          throw new ServerHttpError(409, 'room_missing', `Room "${rid}" no longer exists.`);
        }
        const ev = evaluateRoomAvailability(
          room,
          snapshot.bookings,
          p.newCheckInISO,
          p.newCheckOutISO,
          snapshot.todayISO,
          { excludeBookingId: prevBooking.id, ownedRoomIds: prevOwnedIds }
        );
        if (!ev.available) {
          const alternatives = snapshot.rooms
            .filter(
              (alt) =>
                !p.roomIds.includes(alt.id) &&
                evaluateRoomAvailability(
                  alt,
                  snapshot.bookings,
                  p.newCheckInISO,
                  p.newCheckOutISO,
                  snapshot.todayISO,
                  { excludeBookingId: prevBooking.id, ownedRoomIds: prevOwnedIds }
                ).available
            )
            .map(summarizeRoomForClient);
          throw new ServerHttpError(
            409,
            'room_unavailable_on_confirm',
            `${room.roomName} is no longer available (${ev.reason}). Update cancelled safely.`,
            { alternativeAvailableRooms: alternatives }
          );
        }
        nextRooms.push(room);
      }

      const allocations = nextRooms.map(roomToAllocation);
      const nights = diffNights(p.newCheckInISO, p.newCheckOutISO);
      const nowISO = new Date().toISOString();
      const nextBooking: Booking = stripUndefinedDeep({
        ...prevBooking,
        id: prevBooking.id,
        bookingCode: prevBooking.bookingCode,
        createdAt: prevBooking.createdAt,
        createdBy: prevBooking.createdBy,
        guestName: p.guestName || prevBooking.guestName,
        ...(p.guestPhone ? { guestPhone: p.guestPhone } : {}),
        ...(p.guestEmail ? { guestEmail: p.guestEmail } : {}),
        roomId: nextRooms[0].id,
        roomIds: nextRooms.map((r) => r.id),
        roomAllocations: allocations,
        roomNumber: formatBookingRoomSummary(allocations, 80),
        roomType: formatBookingCategorySummary(allocations, 80) || nextRooms[0].categoryName,
        roomCategory: formatBookingCategorySummary(allocations, 80) || nextRooms[0].categoryName,
        startDate: formatShortDate(p.newCheckInISO),
        endDate: formatShortDate(p.newCheckOutISO),
        checkInDateISO: p.newCheckInISO,
        checkOutDateISO: p.newCheckOutISO,
        nights,
        avgDailyRate: allocations.reduce((s, a) => s + (a.ratePerNight || 0), 0),
        ...(p.completeQuickHold
          ? {
              isQuickHold: false,
              detailsPending: false,
              bookingStatus: p.bookingStatus || 'Confirmed',
            }
          : {}),
        updatedAt: nowISO,
        modificationHistory: [
          ...(prevBooking.modificationHistory || []),
          {
            timestamp: nowISO,
            actor: `${staff.fullName} (via ResortDesk AI)`,
            summary: p.changeSummary,
          },
        ],
      });

      const writes: FirestoreRestWrite[] = [
        {
          update: {
            name: buildFirestoreDocName('bookings', nextBooking.id),
            fields: toFirestoreFields(nextBooking as unknown as Record<string, unknown>),
          },
          currentDocument: prevUpdateTime ? { updateTime: prevUpdateTime } : { exists: true },
        },
      ];

      await fsCommitTransaction(staff.idToken, txToken, writes);
      txToken = null;
      record.executed = true;
      record.card.status = 'confirmed';

      return {
        ok: true,
        actionId: cleanActionId,
        actionType: record.actionType,
        booking: nextBooking,
        message: `Reservation ${nextBooking.bookingCode || nextBooking.id} updated successfully.`,
      };
    }

    if (record.actionType === 'cancel_reservation' && record.cancelPayload) {
      const { bookingId, reason } = record.cancelPayload;
      const bookingSnap = await fsGetDoc<Booking & Record<string, unknown>>(
        staff.idToken,
        'bookings',
        bookingId
      );
      if (!bookingSnap.exists || !bookingSnap.data) {
        throw new ServerHttpError(404, 'booking_not_found', 'Reservation no longer exists.');
      }
      const prev = bookingSnap.data;
      if (prev.bookingStatus === 'Cancelled') {
        throw new ServerHttpError(409, 'already_cancelled', 'This reservation is already cancelled.');
      }

      const nowISO = new Date().toISOString();
      const updatedFields = stripUndefinedDeep({
        ...prev,
        bookingStatus: 'Cancelled' as const,
        isQuickHold: false,
        detailsPending: false,
        balanceDue: 0,
        updatedAt: nowISO,
        modificationHistory: [
          ...(prev.modificationHistory || []),
          {
            timestamp: nowISO,
            actor: `${staff.fullName} (via ResortDesk AI)`,
            summary: reason ? `Cancelled: ${reason}` : 'Reservation cancelled and room dates released',
          },
        ],
      });

      const writes: FirestoreRestWrite[] = [
        {
          update: {
            name: buildFirestoreDocName('bookings', bookingId),
            fields: toFirestoreFields(updatedFields as unknown as Record<string, unknown>),
          },
          currentDocument: bookingSnap.updateTime
            ? { updateTime: bookingSnap.updateTime }
            : { exists: true },
        },
      ];

      if (prev.bookingStatus === 'Checked-in') {
        for (const rid of getBookingRoomIds(prev)) {
          writes.push({
            update: {
              name: buildFirestoreDocName('rooms', rid),
              fields: toFirestoreFields({ status: 'Available' }),
            },
            updateMask: { fieldPaths: ['status'] },
          });
        }
      }

      if (prev.invoice?.invoiceNumber) {
        const invoiceDocId = prev.invoice.invoiceNumber.replace(/[^\w-]/g, '_');
        const invSnap = await fsGetDoc<Record<string, unknown>>(
          staff.idToken,
          'invoices',
          invoiceDocId
        ).catch(() => ({ exists: false as const }));
        if (invSnap.exists && 'data' in invSnap && invSnap.data) {
          writes.push({
            update: {
              name: buildFirestoreDocName('invoices', invoiceDocId),
              fields: toFirestoreFields({ ...invSnap.data, dueAmount: 0 }),
            },
            updateMask: { fieldPaths: ['dueAmount'] },
          });
        }
      }

      await fsCommitTransaction(staff.idToken, txToken, writes);
      txToken = null;
      record.executed = true;
      record.card.status = 'cancelled';

      return {
        ok: true,
        actionId: cleanActionId,
        actionType: record.actionType,
        booking: updatedFields as Booking,
        message: `Reservation ${prev.bookingCode || prev.id} cancelled and room dates released.`,
      };
    }

    throw new ServerHttpError(400, 'invalid_action', 'Unsupported pending action payload.');
  } catch (err) {
    if (txToken) {
      await fsRollback(staff.idToken, txToken);
    }
    if (err instanceof ServerHttpError && err.code === 'room_unavailable_on_confirm') {
      record.card.status = 'conflict';
      pendingActionStore.delete(cleanActionId);
    }
    throw err;
  } finally {
    record.inProgress = false;
  }
}

export function cancelPendingAssistantAction(
  staff: AuthenticatedStaffContext,
  actionId: string
): boolean {
  const rec = pendingActionStore.get((actionId || '').trim());
  if (!rec) return false;
  if (rec.uid !== staff.uid) {
    throw new ServerHttpError(403, 'action_owner_mismatch', 'Cannot discard another staff member’s pending preview.');
  }
  pendingActionStore.delete(rec.actionId);
  return true;
}
