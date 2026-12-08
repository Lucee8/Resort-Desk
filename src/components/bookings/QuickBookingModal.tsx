import React, { useMemo, useRef, useState } from 'react';
import {
  X,
  Zap,
  Calendar,
  BedDouble,
  AlertCircle,
  CheckCircle2,
  Loader2,
  Plus,
  Check,
  Trash2,
  Wrench,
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
    rooms: RoomUnit[];
    checkInISO: string;
    checkOutISO: string;
  }) => Promise<Booking>;
}

function getRoomUnavailabilityReason(
  room: RoomUnit,
  bookings: Booking[],
  checkInISO: string,
  checkOutISO: string,
  nights: number
): string | null {
  if (nights <= 0) {
    return 'Check-out date must be at least 1 night after check-in date.';
  }
  if (room.status === 'Maintenance') {
    return 'Under Maintenance';
  }
  const todayISO = getTodayISO();
  if (
    checkInISO <= todayISO &&
    checkOutISO > todayISO &&
    (room.status === 'Deep Clean' || room.status === 'Occupied')
  ) {
    return `Marked "${room.status}" today`;
  }
  const conflict = getRoomConflict(room, bookings, checkInISO, checkOutISO);
  if (conflict) {
    return `Booked by ${conflict.guestName} (${conflict.bookingCode || conflict.id})`;
  }
  return null;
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
  const [selectedRoomIds, setSelectedRoomIds] = useState<string[]>(() => {
    if (!prefillRoom) return [];
    const issue = getRoomUnavailabilityReason(
      prefillRoom,
      existingBookings,
      initialCheckIn,
      initialCheckOut,
      diffNights(initialCheckIn, initialCheckOut)
    );
    return issue ? [] : [prefillRoom.id];
  });
  const [guestOrNote, setGuestOrNote] = useState<string>('');
  const [submitting, setSubmitting] = useState<boolean>(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const categorySelectRef = useRef<HTMLSelectElement | null>(null);
  const nights = diffNights(checkInISO, checkOutISO);

  const categorySummariesMap = useMemo(() => {
    const map = new Map<string, ReturnType<typeof getCategoryAvailabilitySummary>>();
    for (const catName of categoryNames) {
      const catMeta = categories?.find(
        (c) => c.name.trim().toLowerCase() === catName.trim().toLowerCase()
      );
      map.set(
        catName,
        getCategoryAvailabilitySummary({
          categoryName: catName,
          categoryId: catMeta?.id,
          rooms,
          bookings: existingBookings,
          checkInISO,
          checkOutISO,
          nights,
        })
      );
    }
    return map;
  }, [categoryNames, categories, rooms, existingBookings, checkInISO, checkOutISO, nights]);

  const categorySummary = categorySummariesMap.get(selectedCategory) || {
    totalUnits: 0,
    maintenanceCount: 0,
    reservedCount: 0,
    availableUnits: [],
    availableCount: 0,
    statusType: 'no_units' as const,
    badgeLabel: 'No Units Added',
  };

  const categoryRooms = useMemo(() => {
    const catMeta = categories?.find(
      (c) => c.name.trim().toLowerCase() === selectedCategory.trim().toLowerCase()
    );
    return rooms.filter((r) => doesRoomBelongToCategory(r, selectedCategory, catMeta?.id));
  }, [categories, selectedCategory, rooms]);

  const selectedRooms = useMemo(() => {
    const seen = new Set<string>();
    const list: RoomUnit[] = [];
    for (const rid of selectedRoomIds) {
      if (seen.has(rid)) continue;
      const room = rooms.find((r) => r.id === rid);
      if (room) {
        seen.add(rid);
        list.push(room);
      }
    }
    return list;
  }, [selectedRoomIds, rooms]);

  const selectedRoomIssues = useMemo(() => {
    const map = new Map<string, string>();
    for (const room of selectedRooms) {
      const reason = getRoomUnavailabilityReason(
        room,
        existingBookings,
        checkInISO,
        checkOutISO,
        nights
      );
      if (reason) {
        map.set(room.id, reason);
      }
    }
    return map;
  }, [selectedRooms, existingBookings, checkInISO, checkOutISO, nights]);

  const selectedUniqueCategoriesCount = useMemo(
    () => new Set(selectedRooms.map((r) => r.categoryName)).size,
    [selectedRooms]
  );

  const combinedNightlyRate = useMemo(
    () => selectedRooms.reduce((sum, r) => sum + (r.ratePerNight || 0), 0),
    [selectedRooms]
  );

  const toggleRoomSelection = (room: RoomUnit) => {
    setErrorMsg(null);
    const isAlreadySelected = selectedRoomIds.includes(room.id);
    if (isAlreadySelected) {
      setSelectedRoomIds((prev) => prev.filter((id) => id !== room.id));
      return;
    }
    const issue = getRoomUnavailabilityReason(room, existingBookings, checkInISO, checkOutISO, nights);
    if (issue) return;
    setSelectedRoomIds((prev) => (prev.includes(room.id) ? prev : [...prev, room.id]));
  };

  const removeSelectedRoom = (roomId: string) => {
    setErrorMsg(null);
    setSelectedRoomIds((prev) => prev.filter((id) => id !== roomId));
  };

  const handleAddAnotherRoom = () => {
    // Focus the category picker or jump to a category that still has unselected available rooms
    const currentCatHasMoreFree = categorySummary.availableUnits.some(
      (r) => !selectedRoomIds.includes(r.id)
    );
    if (!currentCatHasMoreFree) {
      const nextCat = categoryNames.find((cat) => {
        if (cat === selectedCategory) return false;
        const summary = categorySummariesMap.get(cat);
        return Boolean(summary?.availableUnits.some((r) => !selectedRoomIds.includes(r.id)));
      });
      if (nextCat) {
        setSelectedCategory(nextCat);
      }
    }
    categorySelectRef.current?.focus();
  };

  const validationError = useMemo(() => {
    if (rooms.length === 0) {
      return 'No physical room or cottage units are configured yet. Add units in Room Management first.';
    }
    if (nights <= 0) {
      return 'Check-out date must be at least 1 night after check-in date.';
    }
    if (selectedRooms.length === 0) {
      return 'Please select at least one physical room to hold.';
    }
    if (selectedRoomIssues.size > 0) {
      const firstEntry = Array.from(selectedRoomIssues.entries())[0];
      const conflictingRoom = selectedRooms.find((r) => r.id === firstEntry[0]);
      return `${conflictingRoom?.roomName || 'A selected room'} is unavailable for the selected dates (${firstEntry[1]}). Remove or replace it before saving.`;
    }
    return null;
  }, [rooms.length, nights, selectedRooms, selectedRoomIssues]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);

    if (!guestOrNote.trim()) {
      setErrorMsg('Please enter a guest name or quick booking note.');
      return;
    }
    if (validationError || selectedRooms.length === 0) {
      setErrorMsg(validationError || 'Please select at least one available room.');
      return;
    }

    setSubmitting(true);
    try {
      await onCreateQuickBooking({
        guestOrNote: guestOrNote.trim(),
        rooms: selectedRooms,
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
      <div className="bg-white w-full max-w-xl rounded-2xl border border-[#E9ECE9] shadow-2xl overflow-hidden flex flex-col max-h-[92vh]">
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
                Hold one or multiple rooms instantly · Complete guest &amp; GST details later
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

          {/* Multi-Room Allocation Workspace */}
          <div className="bg-[#F7F6F3] rounded-xl border border-[#E9ECE9] p-3.5 flex flex-col gap-3">
            {/* Category Selector Header */}
            <div className="flex flex-col sm:flex-row sm:items-end gap-2.5">
              <div className="flex-1">
                <label className="block text-[10px] font-bold uppercase text-[#777F7B] mb-1">
                  Room Category
                </label>
                <select
                  ref={categorySelectRef}
                  value={selectedCategory}
                  onChange={(e) => setSelectedCategory(e.target.value)}
                  className="w-full px-3 py-2 rounded-xl border border-[#E9ECE9] bg-white text-xs font-bold text-[#17221F] focus:outline-none focus:border-[#004B38]"
                >
                  {categoryNames.map((cat) => {
                    const summary = categorySummariesMap.get(cat);
                    const countLabel = summary
                      ? summary.totalUnits === 0
                        ? '0 units'
                        : `${summary.availableCount}/${summary.totalUnits} free`
                      : '';
                    return (
                      <option key={cat} value={cat}>
                        {cat} {countLabel ? `(${countLabel})` : ''}
                      </option>
                    );
                  })}
                </select>
              </div>
              <div className="flex items-center justify-between sm:justify-end gap-2 pb-1">
                <span className="text-[10px] font-bold text-[#004B38] bg-[#B7F2DC]/50 px-2.5 py-1 rounded-lg tabular-nums">
                  {categorySummary.availableCount}/{categorySummary.totalUnits} free in category
                </span>
              </div>
            </div>

            {/* Physical Rooms List for Selected Category */}
            <div>
              <div className="flex items-center justify-between mb-1.5">
                <span className="text-[10px] font-bold uppercase text-[#777F7B] flex items-center gap-1">
                  <BedDouble className="w-3 h-3 text-[#004B38]" />
                  <span>Select Physical Rooms ({selectedCategory})</span>
                </span>
                <span className="text-[10px] text-[#777F7B]">
                  Click rooms to add/remove across any categories
                </span>
              </div>

              {categoryRooms.length === 0 ? (
                <div className="p-3 rounded-xl bg-white border border-[#E9ECE9] text-xs font-semibold text-[#777F7B] text-center">
                  No physical units added under &ldquo;{selectedCategory}&rdquo;. Choose another category or add units in Room Management.
                </div>
              ) : (
                <div className="max-h-44 overflow-y-auto space-y-1.5 pr-0.5">
                  {categoryRooms.map((unit) => {
                    const isSelected = selectedRoomIds.includes(unit.id);
                    const issue = getRoomUnavailabilityReason(
                      unit,
                      existingBookings,
                      checkInISO,
                      checkOutISO,
                      nights
                    );
                    const isMaintenance = unit.status === 'Maintenance';
                    const isDisabled = !isSelected && Boolean(issue);

                    return (
                      <button
                        key={unit.id}
                        type="button"
                        disabled={isDisabled}
                        onClick={() => toggleRoomSelection(unit)}
                        className={`w-full text-left px-3 py-2 rounded-xl border transition-all flex items-center justify-between gap-2 ${
                          isSelected
                            ? issue
                              ? 'bg-rose-50 border-rose-300 text-rose-900'
                              : 'bg-[#004B38] border-[#004B38] text-white shadow-xs cursor-pointer'
                            : isDisabled
                              ? 'bg-white/60 border-[#E9ECE9] text-[#777F7B] opacity-70 cursor-not-allowed'
                              : 'bg-white border-[#E9ECE9] text-[#17221F] hover:border-[#004B38]/60 hover:bg-[#B7F2DC]/15 cursor-pointer'
                        }`}
                      >
                        <div className="flex items-center gap-2.5 min-w-0">
                          <span
                            className={`w-4.5 h-4.5 rounded-md border flex items-center justify-center shrink-0 ${
                              isSelected
                                ? issue
                                  ? 'bg-rose-600 border-rose-600 text-white'
                                  : 'bg-[#B7F2DC] border-[#B7F2DC] text-[#004B38]'
                                : 'border-[#CBD5D0] bg-[#F7F6F3]'
                            }`}
                          >
                            {isSelected && <Check className="w-3 h-3 stroke-[3]" />}
                          </span>
                          <div className="min-w-0">
                            <div className="flex items-center gap-1.5">
                              <span className="text-xs font-extrabold truncate">
                                {unit.roomName}
                              </span>
                              <span
                                className={`text-[10px] font-semibold ${
                                  isSelected && !issue ? 'text-[#B7F2DC]' : 'text-[#777F7B]'
                                }`}
                              >
                                #{unit.roomNumber}
                              </span>
                            </div>
                            {issue && (
                              <p
                                className={`text-[10px] font-semibold truncate ${
                                  isSelected ? 'text-rose-700' : 'text-rose-600'
                                }`}
                              >
                                {issue}
                              </p>
                            )}
                          </div>
                        </div>

                        <div className="flex items-center gap-2 shrink-0">
                          <span
                            className={`text-[11px] font-extrabold tabular-nums ${
                              isSelected && !issue ? 'text-white' : 'text-[#17221F]'
                            }`}
                          >
                            {formatINR(unit.ratePerNight)}/N
                          </span>
                          {isSelected ? (
                            <span
                              className={`text-[10px] font-extrabold px-2 py-0.5 rounded-full ${
                                issue
                                  ? 'bg-rose-600 text-white'
                                  : 'bg-white/20 text-[#B7F2DC]'
                              }`}
                            >
                              {issue ? 'Conflict' : 'Selected'}
                            </span>
                          ) : isMaintenance ? (
                            <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-slate-200 text-slate-700 flex items-center gap-1">
                              <Wrench className="w-2.5 h-2.5" />
                              Maintenance
                            </span>
                          ) : issue ? (
                            <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-rose-100 text-rose-700">
                              Unavailable
                            </span>
                          ) : (
                            <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-emerald-50 text-emerald-700">
                              Available
                            </span>
                          )}
                        </div>
                      </button>
                    );
                  })}
                </div>
              )}
            </div>

            {/* Selected Rooms Summary */}
            <div className="bg-white rounded-xl border border-[#E9ECE9] p-3 flex flex-col gap-2">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <span className="text-[11px] font-extrabold uppercase tracking-wider text-[#17221F]">
                    Selected Rooms ({selectedRooms.length})
                  </span>
                  {selectedRooms.length > 0 && (
                    <span className="text-[10px] font-bold text-[#004B38] bg-[#B7F2DC]/50 px-2 py-0.5 rounded-full tabular-nums">
                      {formatINR(combinedNightlyRate)}/night total
                    </span>
                  )}
                </div>
                <button
                  type="button"
                  onClick={handleAddAnotherRoom}
                  className="text-[11px] font-bold text-[#004B38] hover:text-[#003D2E] flex items-center gap-1 px-2 py-1 rounded-lg hover:bg-[#B7F2DC]/30 cursor-pointer"
                >
                  <Plus className="w-3.5 h-3.5" />
                  <span>Add Another Room</span>
                </button>
              </div>

              {selectedRooms.length === 0 ? (
                <p className="text-[11px] font-medium text-[#777F7B] py-1">
                  No rooms selected yet. Pick one or more available rooms above (you can switch categories to combine rooms).
                </p>
              ) : (
                <div className="flex flex-col gap-1.5 max-h-32 overflow-y-auto pr-0.5">
                  {selectedRooms.map((room) => {
                    const issue = selectedRoomIssues.get(room.id);
                    return (
                      <div
                        key={room.id}
                        className={`flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg border text-xs ${
                          issue
                            ? 'bg-rose-50 border-rose-200 text-rose-900'
                            : 'bg-[#F7F6F3] border-[#E9ECE9] text-[#17221F]'
                        }`}
                      >
                        <div className="min-w-0 flex items-center gap-2">
                          <BedDouble
                            className={`w-3.5 h-3.5 shrink-0 ${
                              issue ? 'text-rose-600' : 'text-[#004B38]'
                            }`}
                          />
                          <div className="min-w-0">
                            <div className="font-bold truncate">
                              {room.roomName}{' '}
                              <span className="text-[10px] font-semibold text-[#777F7B]">
                                #{room.roomNumber} · {room.categoryName}
                              </span>
                            </div>
                            {issue && (
                              <div className="text-[10px] font-bold text-rose-700 truncate">
                                Conflict: {issue}
                              </div>
                            )}
                          </div>
                        </div>

                        <div className="flex items-center gap-2 shrink-0">
                          <span className="text-[11px] font-extrabold tabular-nums">
                            {formatINR(room.ratePerNight)}/N
                          </span>
                          <button
                            type="button"
                            onClick={() => removeSelectedRoom(room.id)}
                            title={`Remove ${room.roomName}`}
                            className="p-1 rounded-md text-[#777F7B] hover:text-rose-700 hover:bg-rose-100 cursor-pointer"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>

            {/* Readiness / Conflict Summary */}
            {validationError ? (
              <div className="p-2.5 rounded-lg bg-rose-50 border border-rose-200 text-rose-800 text-[11px] font-semibold flex items-start gap-2">
                <AlertCircle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                <span>{validationError}</span>
              </div>
            ) : (
              <div className="p-2.5 rounded-lg bg-orange-50 border border-dashed border-orange-300 text-orange-900 text-[11px] font-semibold flex items-center justify-between gap-2">
                <div className="flex items-center gap-1.5 min-w-0">
                  <CheckCircle2 className="w-3.5 h-3.5 text-orange-700 shrink-0" />
                  <span className="truncate">
                    Ready to hold{' '}
                    <strong>
                      {selectedRooms.length}{' '}
                      {selectedRooms.length === 1 ? 'room' : 'rooms'}
                    </strong>
                    {selectedUniqueCategoriesCount > 1
                      ? ` across ${selectedUniqueCategoriesCount} categories`
                      : ''}{' '}
                    ({formatFullDate(checkInISO)} – {formatFullDate(checkOutISO)})
                  </span>
                </div>
                <span className="text-[10px] font-bold text-orange-800 shrink-0">
                  Details Pending
                </span>
              </div>
            )}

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
              disabled={submitting || Boolean(validationError) || selectedRooms.length === 0}
              className="px-5 py-2.5 rounded-xl bg-[#004B38] hover:bg-[#003D2E] text-white text-xs font-bold flex items-center gap-1.5 shadow-sm cursor-pointer disabled:opacity-50"
            >
              {submitting ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <Zap className="w-3.5 h-3.5 text-[#B7F2DC]" />
              )}
              <span>
                {submitting
                  ? 'Saving Quick Hold...'
                  : selectedRooms.length > 1
                    ? `Save Quick Booking (${selectedRooms.length} Rooms)`
                    : 'Save Quick Booking'}
              </span>
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
