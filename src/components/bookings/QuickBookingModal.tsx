import React, { useEffect, useMemo, useState } from 'react';
import {
  X,
  Zap,
  Calendar,
  BedDouble,
  AlertCircle,
  CheckCircle2,
  Loader2,
} from 'lucide-react';
import { Booking, RoomCategory, RoomUnit } from '../../types';
import {
  addDaysISO,
  diffNights,
  doesRoomBelongToCategory,
  formatFullDate,
  formatINR,
  getCategoryAvailabilitySummary,
  getRoomConflict,
  getTodayISO,
  isRoomAvailableForRange,
} from '../../utils/bookingUtils';
import { resolveDynamicCategoryNames } from '../rooms/categorySafetyUtils';

interface QuickBookingModalProps {
  rooms: RoomUnit[];
  categories?: RoomCategory[];
  existingBookings: Booking[];
  prefillRoom?: RoomUnit | null;
  prefillCategoryName?: string | null;
  prefillCheckInISO?: string | null;
  createdByLabel: string;
  onClose: () => void;
  onCreateQuickBooking: (params: {
    guestOrNote: string;
    room: RoomUnit;
    checkInISO: string;
    checkOutISO: string;
  }) => Promise<Booking>;
}

export default function QuickBookingModal({
  rooms,
  categories,
  existingBookings,
  prefillRoom,
  prefillCategoryName,
  prefillCheckInISO,
  createdByLabel,
  onClose,
  onCreateQuickBooking,
}: QuickBookingModalProps) {
  const initialCheckIn = prefillCheckInISO || getTodayISO();
  const initialCheckOut = addDaysISO(initialCheckIn, 1);

  const categoryNames = useMemo(() => {
    const names = resolveDynamicCategoryNames(categories);
    rooms.forEach((r) => {
      if (r.categoryName && !names.some((n) => n.toLowerCase() === r.categoryName.toLowerCase())) {
        names.push(r.categoryName);
      }
    });
    return names;
  }, [categories, rooms]);

  const [checkInISO, setCheckInISO] = useState<string>(initialCheckIn);
  const [checkOutISO, setCheckOutISO] = useState<string>(initialCheckOut);
  const [selectedCategory, setSelectedCategory] = useState<string>(
    prefillRoom?.categoryName || prefillCategoryName || categoryNames[0] || ''
  );
  const [selectedRoomId, setSelectedRoomId] = useState<string>(prefillRoom?.id || '');
  const [guestOrNote, setGuestOrNote] = useState<string>('');
  const [submitting, setSubmitting] = useState<boolean>(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const nights = diffNights(checkInISO, checkOutISO);

  // Availability summary for selected category & dates
  const categorySummary = useMemo(() => {
    const catMeta = categories?.find(
      (c) => c.name.trim().toLowerCase() === selectedCategory.trim().toLowerCase()
    );
    return getCategoryAvailabilitySummary({
      categoryName: selectedCategory,
      categoryId: catMeta?.id,
      rooms,
      bookings: existingBookings,
      checkInISO,
      checkOutISO,
      nights,
    });
  }, [categories, selectedCategory, rooms, existingBookings, checkInISO, checkOutISO, nights]);

  const categoryRooms = useMemo(() => {
    const catMeta = categories?.find(
      (c) => c.name.trim().toLowerCase() === selectedCategory.trim().toLowerCase()
    );
    return rooms.filter((r) => doesRoomBelongToCategory(r, selectedCategory, catMeta?.id));
  }, [categories, selectedCategory, rooms]);

  // Keep selectedRoomId pointing to an actually available room in Workflow B or validate prefilled room
  useEffect(() => {
    if (prefillRoom && selectedCategory.toLowerCase() === prefillRoom.categoryName.toLowerCase()) {
      setSelectedRoomId(prefillRoom.id);
      return;
    }
    const stillValid = categorySummary.availableUnits.some((r) => r.id === selectedRoomId);
    if (!stillValid) {
      setSelectedRoomId(categorySummary.availableUnits[0]?.id || '');
    }
  }, [prefillRoom, selectedCategory, categorySummary.availableUnits, selectedRoomId]);

  const activeRoom = useMemo(
    () => rooms.find((r) => r.id === selectedRoomId) || categorySummary.availableUnits[0] || null,
    [rooms, selectedRoomId, categorySummary.availableUnits]
  );

  // Live conflict check for activeRoom & dates
  const roomConflictReason = useMemo(() => {
    if (rooms.length === 0) {
      return 'No physical room or cottage units are configured yet. Add units in Room Management first.';
    }
    if (nights <= 0) {
      return 'Check-out date must be at least 1 night after check-in date.';
    }
    if (categoryRooms.length === 0) {
      return `No physical units exist under "${selectedCategory}". Please select another category or add a unit in Room Management.`;
    }
    if (!activeRoom) {
      return categorySummary.statusType === 'maintenance'
        ? `All units in ${selectedCategory} are currently under Maintenance.`
        : `No physical rooms in ${selectedCategory} are available from ${checkInISO} to ${checkOutISO}.`;
    }
    if (activeRoom.status === 'Maintenance') {
      return `${activeRoom.roomName} is currently marked under Maintenance.`;
    }
    const todayISO = getTodayISO();
    if (
      checkInISO <= todayISO &&
      checkOutISO > todayISO &&
      (activeRoom.status === 'Deep Clean' || activeRoom.status === 'Occupied')
    ) {
      return `${activeRoom.roomName} is currently marked "${activeRoom.status}" for today.`;
    }
    const conflict = getRoomConflict(activeRoom, existingBookings, checkInISO, checkOutISO);
    if (conflict) {
      return `${activeRoom.roomName} already has ${conflict.bookingCode || conflict.id} (${conflict.guestName}) overlapping these dates.`;
    }
    if (!isRoomAvailableForRange(activeRoom, existingBookings, checkInISO, checkOutISO)) {
      return `${activeRoom.roomName} is unavailable for the selected dates.`;
    }
    return null;
  }, [
    rooms.length,
    nights,
    categoryRooms.length,
    selectedCategory,
    activeRoom,
    categorySummary.statusType,
    checkInISO,
    checkOutISO,
    existingBookings,
  ]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);

    if (!guestOrNote.trim()) {
      setErrorMsg('Please enter a guest name or quick booking note.');
      return;
    }
    if (roomConflictReason || !activeRoom) {
      setErrorMsg(roomConflictReason || 'Please select an available room.');
      return;
    }

    setSubmitting(true);
    try {
      await onCreateQuickBooking({
        guestOrNote: guestOrNote.trim(),
        room: activeRoom,
        checkInISO,
        checkOutISO,
      });
      onClose();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to save quick booking.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-[#17221F]/60 backdrop-blur-xs flex items-center justify-center p-4">
      <div className="bg-white w-full max-w-lg rounded-2xl border border-[#E9ECE9] shadow-2xl overflow-hidden flex flex-col max-h-[92vh]">
        {/* Header */}
        <div className="bg-[#004B38] text-white px-5 py-4 flex items-center justify-between shrink-0">
          <div className="flex items-center gap-3">
            <div className="w-9 h-9 rounded-xl bg-white/15 flex items-center justify-center text-[#B7F2DC]">
              <Zap className="w-5 h-5" />
            </div>
            <div>
              <h2 className="text-base font-extrabold tracking-tight leading-tight">
                Quick Booking Hold
              </h2>
              <p className="text-[11px] text-[#B7F2DC]">
                Hold a room instantly · Complete guest &amp; GST details later
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-xl text-white/80 hover:text-white hover:bg-white/10 cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="p-5 flex flex-col gap-4 overflow-y-auto">
          {errorMsg && (
            <div className="p-3 rounded-xl bg-rose-50 border border-rose-200 text-rose-700 text-xs font-bold flex items-start gap-2">
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
              <span>{errorMsg}</span>
            </div>
          )}

          {/* Mandatory Guest Name / Note */}
          <div>
            <label className="block text-[11px] font-extrabold uppercase tracking-wider text-[#17221F] mb-1.5">
              Guest Name or Booking Note *
            </label>
            <input
              type="text"
              autoFocus
              required
              value={guestOrNote}
              onChange={(e) => setGuestOrNote(e.target.value)}
              placeholder="e.g. Rahul Sharma or Call hold - Tarkarli group"
              className="w-full px-3.5 py-2.5 rounded-xl border border-[#004B38]/40 bg-[#F7F6F3]/60 text-sm font-semibold text-[#17221F] placeholder-[#777F7B] focus:outline-none focus:border-[#004B38] focus:bg-white"
            />
            <p className="text-[10px] text-[#777F7B] mt-1">
              Only field required. Phone, email, meal plan, and GST billing can be added later.
            </p>
          </div>

          {/* Stay Dates */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-[10px] font-bold uppercase text-[#777F7B] mb-1 flex items-center gap-1">
                <Calendar className="w-3 h-3 text-[#004B38]" />
                <span>Check-In Date</span>
              </label>
              <input
                type="date"
                value={checkInISO}
                onChange={(e) => {
                  const val = e.target.value;
                  setCheckInISO(val);
                  if (val >= checkOutISO) {
                    setCheckOutISO(addDaysISO(val, 1));
                  }
                }}
                className="w-full px-3 py-2 rounded-xl border border-[#E9ECE9] bg-[#F7F6F3]/60 text-xs font-bold text-[#17221F] focus:outline-none focus:border-[#004B38]"
              />
            </div>

            <div>
              <div className="flex items-center justify-between mb-1">
                <label className="text-[10px] font-bold uppercase text-[#777F7B]">
                  Check-Out Date
                </label>
                <span className="text-[10px] font-extrabold px-2 py-0.5 rounded-full bg-[#B7F2DC]/60 text-[#004B38] tabular-nums">
                  {nights > 0 ? `${nights} ${nights === 1 ? 'Night' : 'Nights'}` : 'Invalid'}
                </span>
              </div>
              <input
                type="date"
                value={checkOutISO}
                min={addDaysISO(checkInISO, 1)}
                onChange={(e) => setCheckOutISO(e.target.value)}
                className="w-full px-3 py-2 rounded-xl border border-[#E9ECE9] bg-[#F7F6F3]/60 text-xs font-bold text-[#17221F] focus:outline-none focus:border-[#004B38]"
              />
            </div>
          </div>

          {/* Category & Physical Room Assignment */}
          <div className="bg-[#F7F6F3] rounded-xl border border-[#E9ECE9] p-3.5 flex flex-col gap-3">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-[10px] font-bold uppercase text-[#777F7B] mb-1">
                  Room Category
                </label>
                <select
                  value={selectedCategory}
                  onChange={(e) => {
                    const nextCat = e.target.value;
                    setSelectedCategory(nextCat);
                    const catMeta = categories?.find(
                      (c) => c.name.trim().toLowerCase() === nextCat.trim().toLowerCase()
                    );
                    const firstAvailable = rooms.find(
                      (r) =>
                        doesRoomBelongToCategory(r, nextCat, catMeta?.id) &&
                        isRoomAvailableForRange(r, existingBookings, checkInISO, checkOutISO)
                    );
                    setSelectedRoomId(firstAvailable?.id || '');
                  }}
                  className="w-full px-3 py-2 rounded-xl border border-[#E9ECE9] bg-white text-xs font-bold text-[#17221F] focus:outline-none focus:border-[#004B38]"
                >
                  {categoryNames.map((cat) => (
                    <option key={cat} value={cat}>
                      {cat}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <div className="flex items-center justify-between mb-1">
                  <label className="text-[10px] font-bold uppercase text-[#777F7B] flex items-center gap-1">
                    <BedDouble className="w-3 h-3 text-[#004B38]" />
                    <span>Physical Room</span>
                  </label>
                  <span className="text-[10px] font-bold text-[#004B38] tabular-nums">
                    {categorySummary.availableCount}/{categorySummary.totalUnits} free
                  </span>
                </div>
                <select
                  value={activeRoom?.id || ''}
                  onChange={(e) => setSelectedRoomId(e.target.value)}
                  disabled={categoryRooms.length === 0}
                  className="w-full px-3 py-2 rounded-xl border border-[#E9ECE9] bg-white text-xs font-bold text-[#17221F] focus:outline-none focus:border-[#004B38] disabled:opacity-60"
                >
                  {categoryRooms.length === 0 ? (
                    <option value="">No units added</option>
                  ) : categorySummary.availableUnits.length === 0 ? (
                    <option value="">No units free for dates</option>
                  ) : (
                    categorySummary.availableUnits.map((unit) => (
                      <option key={unit.id} value={unit.id}>
                        {unit.roomName} (#{unit.roomNumber}) · {formatINR(unit.ratePerNight)}/N
                      </option>
                    ))
                  )}
                </select>
              </div>
            </div>

            {roomConflictReason ? (
              <div className="p-2.5 rounded-lg bg-rose-50 border border-rose-200 text-rose-800 text-[11px] font-semibold flex items-start gap-2">
                <AlertCircle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                <span>{roomConflictReason}</span>
              </div>
            ) : activeRoom ? (
              <div className="p-2.5 rounded-lg bg-orange-50 border border-dashed border-orange-300 text-orange-900 text-[11px] font-semibold flex items-center justify-between gap-2">
                <div className="flex items-center gap-1.5 min-w-0">
                  <CheckCircle2 className="w-3.5 h-3.5 text-orange-700 shrink-0" />
                  <span className="truncate">
                    Ready to hold <strong>{activeRoom.roomName}</strong> ({formatFullDate(checkInISO)} – {formatFullDate(checkOutISO)})
                  </span>
                </div>
                <span className="text-[10px] font-bold text-orange-800 shrink-0">
                  Details Pending
                </span>
              </div>
            ) : null}

            <div className="text-[10px] text-[#777F7B] flex items-center justify-between">
              <span>Status on save: Quick Hold (Pending · Unpaid)</span>
              <span>Staff: {createdByLabel}</span>
            </div>
          </div>

          {/* Actions */}
          <div className="flex items-center justify-end gap-2.5 pt-1 border-t border-[#E9ECE9]">
            <button
              type="button"
              disabled={submitting}
              onClick={onClose}
              className="px-4 py-2.5 rounded-xl border border-[#E9ECE9] text-xs font-bold text-[#777F7B] hover:bg-[#F7F6F3] cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={submitting || Boolean(roomConflictReason) || !activeRoom}
              className="px-5 py-2.5 rounded-xl bg-[#004B38] hover:bg-[#003D2E] text-white text-xs font-bold flex items-center gap-1.5 shadow-sm cursor-pointer disabled:opacity-50"
            >
              {submitting ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <Zap className="w-3.5 h-3.5 text-[#B7F2DC]" />
              )}
              <span>{submitting ? 'Saving Quick Hold...' : 'Save Quick Booking'}</span>
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
