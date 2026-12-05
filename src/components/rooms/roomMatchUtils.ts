import { Booking, HousekeepingTask, MaintenanceTicket, RoomUnit } from '../../types';
import { getTodayISO, isBookingOccupyingDate, isRoomMatch } from '../../utils/bookingUtils';

/**
 * Normalizes a room label string (e.g., "Cottage 104", "104", "Suite 301")
 * using the same convention as resortDataService.ts so Housekeeping and
 * Maintenance records reliably match canonical RoomUnit documents.
 */
export function normalizeRoomLabel(roomLabel: string): string {
  return roomLabel
    .replace(
      /^(room|cottage|villa|suite|deluxe villa|sunset suite|royal villa|executive suite|garden cottage|deluxe sea view)\s*#?/i,
      ''
    )
    .trim()
    .toLowerCase();
}

export function doesLabelMatchRoom(roomLabel: string | undefined, room: RoomUnit): boolean {
  if (!roomLabel) return false;
  const rawLower = roomLabel.toLowerCase().trim();
  const roomNumLower = room.roomNumber.toLowerCase().trim();
  const roomNameLower = room.roomName.toLowerCase().trim();

  if (rawLower === roomNameLower || rawLower === roomNumLower) {
    return true;
  }

  const cleaned = normalizeRoomLabel(roomLabel);
  if (!cleaned) return false;
  return (
    cleaned === roomNumLower ||
    cleaned === roomNameLower ||
    (cleaned.length >= 2 && cleaned.split(/\s+/)[0] === roomNumLower)
  );
}

export function findOccupyingBookingForRoom(
  room: RoomUnit,
  bookings: Booking[],
  dateISO: string = getTodayISO()
): Booking | undefined {
  return bookings.find((b) => isBookingOccupyingDate(b, dateISO) && isRoomMatch(b, room));
}

export function findActiveHousekeepingForRoom(
  room: RoomUnit,
  housekeeping: HousekeepingTask[]
): HousekeepingTask | undefined {
  return housekeeping.find(
    (task) => task.status !== 'Verified' && doesLabelMatchRoom(task.roomNumber, room)
  );
}

export function findOpenMaintenanceTicketsForRoom(
  room: RoomUnit,
  tickets: MaintenanceTicket[]
): MaintenanceTicket[] {
  return tickets.filter(
    (t) =>
      t.status !== 'Closed' &&
      t.status !== 'Resolved' &&
      doesLabelMatchRoom(t.roomNumber, room)
  );
}

export function getRoomAvailabilityBadgeStyle(status: RoomUnit['status']): {
  badgeClass: string;
  dotClass: string;
  label: string;
} {
  switch (status) {
    case 'Available':
      return {
        badgeClass: 'bg-emerald-50/95 text-[#004B38] border-emerald-200/80',
        dotClass: 'bg-emerald-600',
        label: 'Available',
      };
    case 'Occupied':
      return {
        badgeClass: 'bg-sky-50/95 text-sky-800 border-sky-200/80',
        dotClass: 'bg-sky-600',
        label: 'Occupied',
      };
    case 'Deep Clean':
      return {
        badgeClass: 'bg-amber-50/95 text-amber-800 border-amber-200/80',
        dotClass: 'bg-amber-600',
        label: 'Deep Clean',
      };
    case 'Maintenance':
      return {
        badgeClass: 'bg-rose-50/95 text-rose-800 border-rose-200/80',
        dotClass: 'bg-rose-600',
        label: 'Maintenance',
      };
    default:
      return {
        badgeClass: 'bg-slate-50/95 text-slate-700 border-slate-200',
        dotClass: 'bg-slate-500',
        label: status,
      };
  }
}
