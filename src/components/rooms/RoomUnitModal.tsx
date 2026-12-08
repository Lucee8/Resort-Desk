import React, { useMemo, useState } from 'react';
import {
  AlertCircle,
  BedDouble,
  Trash2,
  X,
} from 'lucide-react';
import { Booking, RoomCategory, RoomUnit } from '../../types';
import { formatINR } from '../../utils/bookingUtils';

interface RoomUnitModalProps {
  unit?: RoomUnit | null;
  categories: RoomCategory[];
  existingRooms: RoomUnit[];
  bookings: Booking[];
  canDeleteUnit: boolean;
  onClose: () => void;
  onSave: (unit: RoomUnit) => Promise<void>;
  onDelete?: (unitId: string) => Promise<void>;
}

const STATUS_OPTIONS: Array<{ value: RoomUnit['status']; label: string; hint: string }> = [
  { value: 'Available', label: 'Available', hint: 'Ready for reservations & walk-in check-ins' },
  { value: 'Occupied', label: 'Occupied', hint: 'Currently occupied in-house' },
  { value: 'Deep Clean', label: 'Deep Clean', hint: 'Undergoing housekeeping turnover' },
  { value: 'Maintenance', label: 'Maintenance', hint: 'Blocked for repairs / inspection' },
];

export default function RoomUnitModal({
  unit,
  categories,
  existingRooms,
  bookings,
  canDeleteUnit,
  onClose,
  onSave,
  onDelete,
}: RoomUnitModalProps) {
  const isEditing = Boolean(unit);

  const initialCategory = useMemo(() => {
    if (unit) {
      return (
        categories.find(
          (c) =>
            (unit.categoryId && c.id === unit.categoryId) ||
            c.name.trim().toLowerCase() === unit.categoryName.trim().toLowerCase()
        ) || categories[0]
      );
    }
    return categories[0];
  }, [unit, categories]);

  const [selectedCategoryId, setSelectedCategoryId] = useState<string>(
    unit?.categoryId || initialCategory?.id || ''
  );
  const [roomName, setRoomName] = useState<string>(unit?.roomName || '');
  const [roomNumber, setRoomNumber] = useState<string>(unit?.roomNumber || '');
  const [status, setStatus] = useState<RoomUnit['status']>(unit?.status || 'Available');
  const [maintenanceNote, setMaintenanceNote] = useState<string>(unit?.maintenanceNote || '');
  const [floorOrWing, setFloorOrWing] = useState<string>(unit?.floorOrWing || 'Main Wing');
  const [subtitle, setSubtitle] = useState<string>(
    unit?.subtitle || initialCategory?.description || ''
  );
  const [ratePerNightStr, setRatePerNightStr] = useState<string>(
    String(unit?.ratePerNight ?? initialCategory?.basePrice ?? '')
  );
  const [maxAdultsStr, setMaxAdultsStr] = useState<string>(String(unit?.maxAdults ?? 2));
  const [maxChildrenStr, setMaxChildrenStr] = useState<string>(String(unit?.maxChildren ?? 1));
  const [thumbnailUrl, setThumbnailUrl] = useState<string>(unit?.thumbnailUrl || '');

  const [rateManuallyEdited, setRateManuallyEdited] = useState<boolean>(isEditing);
  const [subtitleManuallyEdited, setSubtitleManuallyEdited] = useState<boolean>(isEditing);

  const [saving, setSaving] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const selectedCategory = useMemo(
    () => categories.find((c) => c.id === selectedCategoryId) || null,
    [categories, selectedCategoryId]
  );

  const activeBookingsForUnit = useMemo(() => {
    if (!unit) return [];
    return bookings.filter((b) => {
      if (b.bookingStatus === 'Cancelled' || b.bookingStatus === 'Checked-out') return false;
      if (b.roomId && b.roomId === unit.id) return true;
      const bRoom = (b.roomNumber || '').trim().toLowerCase();
      return (
        bRoom === unit.roomName.trim().toLowerCase() ||
        bRoom === unit.roomNumber.trim().toLowerCase()
      );
    });
  }, [unit, bookings]);

  const handleCategoryChange = (nextCatId: string) => {
    setSelectedCategoryId(nextCatId);
    const cat = categories.find((c) => c.id === nextCatId);
    if (!cat) return;
    if (!rateManuallyEdited) {
      setRatePerNightStr(String(cat.basePrice));
    }
    if (!subtitleManuallyEdited) {
      setSubtitle(cat.description || '');
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);

    if (!selectedCategory) {
      setErrorMsg('Please select a parent room category first.');
      return;
    }

    const trimmedName = roomName.trim();
    const trimmedNumber = roomNumber.trim();
    if (!trimmedName) {
      setErrorMsg('Unit name is required (e.g., Mykonos Cottage 101).');
      return;
    }
    if (!trimmedNumber) {
      setErrorMsg('Unit number / code is required (e.g., 101).');
      return;
    }

    const duplicateNumber = existingRooms.some(
      (r) =>
        r.id !== unit?.id &&
        r.roomNumber.trim().toLowerCase() === trimmedNumber.toLowerCase()
    );
    if (duplicateNumber) {
      setErrorMsg(`Unit number "${trimmedNumber}" is already assigned to another cottage/room.`);
      return;
    }

    const duplicateName = existingRooms.some(
      (r) =>
        r.id !== unit?.id &&
        r.roomName.trim().toLowerCase() === trimmedName.toLowerCase()
    );
    if (duplicateName) {
      setErrorMsg(`Unit name "${trimmedName}" already exists.`);
      return;
    }

    const rateNum = Number(ratePerNightStr);
    if (!ratePerNightStr.trim() || !Number.isFinite(rateNum) || rateNum <= 0) {
      setErrorMsg('Nightly rate must be a positive number greater than ₹0.');
      return;
    }

    const maxAdults = Math.max(1, Math.round(Number(maxAdultsStr) || 2));
    const maxChildren = Math.max(0, Math.round(Number(maxChildrenStr) || 0));

    const payload: RoomUnit = {
      ...(unit || {}),
      id: unit?.id || `room-${Date.now()}`,
      roomName: trimmedName,
      roomNumber: trimmedNumber,
      categoryId: selectedCategory.id,
      categoryName: selectedCategory.name,
      subtitle: subtitle.trim() || selectedCategory.description || selectedCategory.name,
      floorOrWing: floorOrWing.trim() || 'Main Wing',
      ratePerNight: Math.round(rateNum),
      maxAdults,
      maxChildren,
      status,
      maintenanceNote: maintenanceNote.trim(),
      amenities:
        unit?.amenities && unit.amenities.length > 0
          ? unit.amenities
          : selectedCategory.amenities || [],
      thumbnailUrl: thumbnailUrl.trim() || undefined,
    };

    setSaving(true);
    try {
      await onSave(payload);
      onClose();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to save room unit.');
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async () => {
    if (!unit || !onDelete) return;
    if (activeBookingsForUnit.length > 0) {
      setErrorMsg(
        `Cannot delete "${unit.roomName}" because it has ${activeBookingsForUnit.length} active or upcoming reservation(s).`
      );
      return;
    }
    setDeleting(true);
    setErrorMsg(null);
    try {
      await onDelete(unit.id);
      onClose();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to delete room unit.');
    } finally {
      setDeleting(false);
    }
  };

  return (
    <div
      className="fixed inset-0 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center z-50 p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="room-unit-modal-title"
    >
      <div className="bg-white rounded-2xl border border-[#E6EAE7] max-w-lg w-full max-h-[90vh] flex flex-col shadow-2xl overflow-hidden">
        {/* Header */}
        <div className="px-6 py-4 border-b border-[#EFF2F0] flex items-center justify-between bg-[#FAFBF9] shrink-0">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-8 h-8 rounded-lg bg-[#004B38] text-white flex items-center justify-center shrink-0">
              <BedDouble className="w-4 h-4" />
            </div>
            <div className="min-w-0">
              <h3 id="room-unit-modal-title" className="text-base font-bold text-[#17221F] truncate">
                {isEditing ? `Edit Room / Cottage Unit` : 'Add Room / Cottage Unit'}
              </h3>
              <p className="text-[11px] text-[#66726D] truncate">
                {isEditing
                  ? `${unit?.roomName} · Linked to parent category`
                  : 'Create an individual bookable cottage or room unit'}
              </p>
            </div>
          </div>
          <button
            type="button"
            aria-label="Close room unit modal"
            onClick={onClose}
            className="p-1.5 rounded-lg text-[#66726D] hover:text-[#17221F] hover:bg-[#EFF2F0] transition-colors cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Form Body */}
        <form onSubmit={handleSubmit} noValidate className="p-6 space-y-4 overflow-y-auto text-xs">
          {errorMsg && (
            <div
              role="alert"
              className="p-3 rounded-xl bg-rose-50 border border-rose-200 text-rose-800 flex items-start gap-2"
            >
              <AlertCircle className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" />
              <span>{errorMsg}</span>
            </div>
          )}

          {categories.length === 0 && (
            <div className="p-3 rounded-xl bg-amber-50 border border-amber-200 text-amber-900">
              No room categories found. Please create a Room Category first before adding physical units.
            </div>
          )}

          {/* Category Selector */}
          <div>
            <label
              htmlFor="unit-category"
              className="block text-[11px] font-semibold text-[#4A5550] mb-1.5"
            >
              Parent Room Category *
            </label>
            <select
              id="unit-category"
              value={selectedCategoryId}
              onChange={(e) => handleCategoryChange(e.target.value)}
              disabled={categories.length === 0}
              className="w-full px-3 py-2 rounded-xl border border-[#DCE2DE] bg-white text-xs font-semibold text-[#17221F] focus:outline-none focus:border-[#004B38]"
              required
            >
              {categories.map((cat) => (
                <option key={cat.id} value={cat.id}>
                  {cat.name} ({formatINR(cat.basePrice)}/night)
                </option>
              ))}
            </select>
          </div>

          {/* Unit Name & Unit Number */}
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div className="sm:col-span-2">
              <label
                htmlFor="unit-name"
                className="block text-[11px] font-semibold text-[#4A5550] mb-1.5"
              >
                Unit Name *
              </label>
              <input
                id="unit-name"
                type="text"
                value={roomName}
                onChange={(e) => setRoomName(e.target.value)}
                placeholder={
                  selectedCategory ? `e.g. ${selectedCategory.name} 101` : 'e.g. Cottage 101'
                }
                className="w-full px-3 py-2 rounded-xl border border-[#DCE2DE] bg-white text-xs font-semibold text-[#17221F] focus:outline-none focus:border-[#004B38]"
                required
              />
            </div>
            <div>
              <label
                htmlFor="unit-number"
                className="block text-[11px] font-semibold text-[#4A5550] mb-1.5"
              >
                Unit # / Code *
              </label>
              <input
                id="unit-number"
                type="text"
                value={roomNumber}
                onChange={(e) => setRoomNumber(e.target.value)}
                placeholder="e.g. 101"
                className="w-full px-3 py-2 rounded-xl border border-[#DCE2DE] bg-white text-xs font-semibold text-[#17221F] tabular-nums focus:outline-none focus:border-[#004B38]"
                required
              />
            </div>
          </div>

          {/* Operational Status & Nightly Rate */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label
                htmlFor="unit-status"
                className="block text-[11px] font-semibold text-[#4A5550] mb-1.5"
              >
                Operational Status *
              </label>
              <select
                id="unit-status"
                value={status}
                onChange={(e) => setStatus(e.target.value as RoomUnit['status'])}
                className="w-full px-3 py-2 rounded-xl border border-[#DCE2DE] bg-white text-xs font-semibold text-[#17221F] focus:outline-none focus:border-[#004B38]"
              >
                {STATUS_OPTIONS.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </select>
              <p className="text-[10px] text-[#66726D] mt-1">
                {STATUS_OPTIONS.find((s) => s.value === status)?.hint}
              </p>
            </div>

            <div>
              <label
                htmlFor="unit-rate"
                className="block text-[11px] font-semibold text-[#4A5550] mb-1.5"
              >
                Nightly Base Rate (₹) *
              </label>
              <input
                id="unit-rate"
                type="number"
                min="1"
                step="1"
                value={ratePerNightStr}
                onChange={(e) => {
                  setRateManuallyEdited(true);
                  setRatePerNightStr(e.target.value);
                }}
                className="w-full px-3 py-2 rounded-xl border border-[#DCE2DE] bg-white text-xs font-bold text-[#004B38] tabular-nums focus:outline-none focus:border-[#004B38]"
                required
              />
            </div>
          </div>

          {/* Wing / Location & Capacity */}
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div>
              <label
                htmlFor="unit-wing"
                className="block text-[11px] font-semibold text-[#4A5550] mb-1.5"
              >
                Wing / Floor
              </label>
              <input
                id="unit-wing"
                type="text"
                value={floorOrWing}
                onChange={(e) => setFloorOrWing(e.target.value)}
                placeholder="e.g. Poolside Wing"
                className="w-full px-3 py-2 rounded-xl border border-[#DCE2DE] bg-white text-xs text-[#17221F] focus:outline-none focus:border-[#004B38]"
              />
            </div>
            <div>
              <label
                htmlFor="unit-adults"
                className="block text-[11px] font-semibold text-[#4A5550] mb-1.5"
              >
                Max Adults
              </label>
              <input
                id="unit-adults"
                type="number"
                min="1"
                max="12"
                value={maxAdultsStr}
                onChange={(e) => setMaxAdultsStr(e.target.value)}
                className="w-full px-3 py-2 rounded-xl border border-[#DCE2DE] bg-white text-xs font-semibold text-[#17221F] tabular-nums focus:outline-none focus:border-[#004B38]"
              />
            </div>
            <div>
              <label
                htmlFor="unit-children"
                className="block text-[11px] font-semibold text-[#4A5550] mb-1.5"
              >
                Max Children
              </label>
              <input
                id="unit-children"
                type="number"
                min="0"
                max="10"
                value={maxChildrenStr}
                onChange={(e) => setMaxChildrenStr(e.target.value)}
                className="w-full px-3 py-2 rounded-xl border border-[#DCE2DE] bg-white text-xs font-semibold text-[#17221F] tabular-nums focus:outline-none focus:border-[#004B38]"
              />
            </div>
          </div>

          {/* Subtitle & Optional Photo URL */}
          <div>
            <label
              htmlFor="unit-subtitle"
              className="block text-[11px] font-semibold text-[#4A5550] mb-1.5"
            >
              Short Description / Features
            </label>
            <input
              id="unit-subtitle"
              type="text"
              value={subtitle}
              onChange={(e) => {
                setSubtitleManuallyEdited(true);
                setSubtitle(e.target.value);
              }}
              placeholder="e.g. Private pool cottage with garden sit-out"
              className="w-full px-3 py-2 rounded-xl border border-[#DCE2DE] bg-white text-xs text-[#17221F] focus:outline-none focus:border-[#004B38]"
            />
          </div>

          {(status === 'Maintenance' || status === 'Deep Clean' || maintenanceNote.trim().length > 0) && (
            <div>
              <label
                htmlFor="unit-note"
                className="block text-[11px] font-semibold text-[#4A5550] mb-1.5"
              >
                Operational / Maintenance Note
              </label>
              <input
                id="unit-note"
                type="text"
                value={maintenanceNote}
                onChange={(e) => setMaintenanceNote(e.target.value)}
                placeholder="e.g. MCB panel replacement in progress"
                className="w-full px-3 py-2 rounded-xl border border-[#DCE2DE] bg-white text-xs text-[#17221F] focus:outline-none focus:border-[#004B38]"
              />
            </div>
          )}

          <div>
            <label
              htmlFor="unit-thumb"
              className="block text-[11px] font-semibold text-[#4A5550] mb-1.5"
            >
              Cottage Photo URL (Optional)
            </label>
            <input
              id="unit-thumb"
              type="url"
              value={thumbnailUrl}
              onChange={(e) => setThumbnailUrl(e.target.value)}
              placeholder="https://..."
              className="w-full px-3 py-2 rounded-xl border border-[#DCE2DE] bg-white text-xs text-[#17221F] focus:outline-none focus:border-[#004B38]"
            />
          </div>

          {/* Delete existing unit (guarded by active bookings) */}
          {isEditing && canDeleteUnit && onDelete && (
            <div className="pt-2 border-t border-[#EFF2F0]">
              {activeBookingsForUnit.length > 0 ? (
                <p className="text-[11px] text-amber-800 bg-amber-50 border border-amber-200 rounded-xl px-3 py-2">
                  This unit has {activeBookingsForUnit.length} active or upcoming reservation(s) and cannot be deleted.
                </p>
              ) : !confirmDelete ? (
                <button
                  type="button"
                  onClick={() => setConfirmDelete(true)}
                  className="text-[11px] font-semibold text-rose-700 hover:text-rose-900 inline-flex items-center gap-1.5 cursor-pointer"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  <span>Delete this room unit</span>
                </button>
              ) : (
                <div className="p-3 rounded-xl bg-rose-50 border border-rose-200 flex items-center justify-between gap-2">
                  <span className="text-[11px] font-semibold text-rose-900">
                    Delete &ldquo;{unit?.roomName}&rdquo; permanently?
                  </span>
                  <div className="flex items-center gap-2 shrink-0">
                    <button
                      type="button"
                      disabled={deleting}
                      onClick={() => setConfirmDelete(false)}
                      className="px-2.5 py-1 rounded-lg bg-white border border-rose-200 text-[11px] font-semibold text-slate-600 cursor-pointer"
                    >
                      Cancel
                    </button>
                    <button
                      type="button"
                      disabled={deleting}
                      onClick={() => void handleDelete()}
                      className="px-2.5 py-1 rounded-lg bg-rose-700 hover:bg-rose-800 text-white text-[11px] font-bold cursor-pointer disabled:opacity-60"
                    >
                      {deleting ? 'Deleting...' : 'Confirm Delete'}
                    </button>
                  </div>
                </div>
              )}
            </div>
          )}

          {/* Footer Actions */}
          <div className="pt-3 border-t border-[#EFF2F0] flex items-center justify-end gap-2.5">
            <button
              type="button"
              disabled={saving || deleting}
              onClick={onClose}
              className="px-4 py-2 rounded-xl border border-[#DCE2DE] text-[#4A5550] hover:bg-[#FAFBF9] font-semibold text-xs cursor-pointer disabled:opacity-60"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={saving || deleting || categories.length === 0}
              className="px-4 py-2 rounded-xl bg-[#004B38] hover:bg-[#003A2B] text-white font-semibold text-xs cursor-pointer disabled:opacity-60"
            >
              {saving ? 'Saving...' : isEditing ? 'Save Unit Changes' : 'Create Room Unit'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
