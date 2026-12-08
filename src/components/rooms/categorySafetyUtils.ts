import { Booking, RoomCategory, RoomUnit } from '../../types';
import { ROOM_CATEGORIES_META } from '../../utils/bookingUtils';

export interface CategoryDeletionAnalysis {
  assignedRooms: RoomUnit[];
  activeBookings: Booking[];
  historicalBookings: Booking[];
  isSafeToDelete: boolean;
  blockReasons: string[];
}

export function getAssignedRoomsForCategory(
  category: Pick<RoomCategory, 'id' | 'name'>,
  rooms: RoomUnit[]
): RoomUnit[] {
  const catNameLower = category.name.trim().toLowerCase();
  const catId = category.id.trim();
  return rooms.filter((r) => {
    if (r.categoryId && r.categoryId.trim() === catId) return true;
    const roomCat = (r.categoryName || '').trim();
    return roomCat.toLowerCase() === catNameLower || roomCat === catId;
  });
}

/**
 * Evaluates whether deleting a RoomCategory is completely safe without
 * breaking any RoomUnit assignments or active/upcoming Booking references.
 * Historical Checked-out / Cancelled bookings already store roomCategory/roomType
 * snapshots on the booking document and remain preserved untouched.
 */
export function analyzeCategoryDeletionSafety(
  category: RoomCategory,
  rooms: RoomUnit[],
  bookings: Booking[]
): CategoryDeletionAnalysis {
  const assignedRooms = getAssignedRoomsForCategory(category, rooms);
  const assignedRoomIds = new Set(assignedRooms.map((r) => r.id));
  const assignedRoomNumbers = new Set(
    assignedRooms
      .map((r) => (r.roomNumber || '').trim().toLowerCase())
      .filter(Boolean)
  );
  const catNameLower = category.name.trim().toLowerCase();
  const catId = category.id.trim();

  const matchingBookings = bookings.filter((b) => {
    const bCatRaw = (b.roomCategory || '').trim();
    const bTypeRaw = (b.roomType || '').trim();
    const bRoomNum = (b.roomNumber || '').trim().toLowerCase();
    const allocMatch = (b.roomAllocations || []).some((alloc) => {
      const aCat = (alloc.categoryName || '').trim();
      const aNum = (alloc.roomNumber || '').trim().toLowerCase();
      return (
        (alloc.categoryId && alloc.categoryId.trim() === catId) ||
        aCat.toLowerCase() === catNameLower ||
        aCat === catId ||
        (alloc.roomId ? assignedRoomIds.has(alloc.roomId) : false) ||
        (aNum ? assignedRoomNumbers.has(aNum) : false)
      );
    });
    const roomIdsMatch = (b.roomIds || []).some((rid) => assignedRoomIds.has(rid));
    return (
      bCatRaw.toLowerCase() === catNameLower ||
      bCatRaw === catId ||
      bTypeRaw.toLowerCase() === catNameLower ||
      bTypeRaw === catId ||
      (b.roomId ? assignedRoomIds.has(b.roomId) : false) ||
      (bRoomNum ? assignedRoomNumbers.has(bRoomNum) : false) ||
      allocMatch ||
      roomIdsMatch
    );
  });

  const activeBookings = matchingBookings.filter(
    (b) => b.bookingStatus !== 'Cancelled' && b.bookingStatus !== 'Checked-out'
  );
  const historicalBookings = matchingBookings.filter(
    (b) => b.bookingStatus === 'Cancelled' || b.bookingStatus === 'Checked-out'
  );

  const blockReasons: string[] = [];

  if (assignedRooms.length > 0) {
    blockReasons.push(
      `${assignedRooms.length} ${
        assignedRooms.length === 1 ? 'room is' : 'rooms are'
      } currently assigned to "${category.name}". Please reassign ${
        assignedRooms.length === 1 ? 'that room' : 'those rooms'
      } to another category first.`
    );
  }

  if (activeBookings.length > 0) {
    blockReasons.push(
      `${activeBookings.length} active or upcoming ${
        activeBookings.length === 1 ? 'reservation references' : 'reservations reference'
      } "${category.name}". Complete, cancel, or reassign active stays before deleting this category.`
    );
  }

  return {
    assignedRooms,
    activeBookings,
    historicalBookings,
    isSafeToDelete: assignedRooms.length === 0 && activeBookings.length === 0,
    blockReasons,
  };
}

/**
 * Resolves live category names from Firestore `roomCategories` while
 * preserving a safe fallback to `ROOM_CATEGORIES_META` when unavailable.
 */
export function resolveDynamicCategoryNames(categories?: RoomCategory[]): string[] {
  if (categories && categories.length > 0) {
    const seen = new Set<string>();
    const result: string[] = [];
    for (const cat of categories) {
      const trimmed = (cat.name || '').trim();
      const key = trimmed.toLowerCase();
      if (trimmed && !seen.has(key)) {
        seen.add(key);
        result.push(trimmed);
      }
    }
    if (result.length > 0) return result;
  }
  return [...ROOM_CATEGORIES_META];
}
