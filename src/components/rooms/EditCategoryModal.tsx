import React, { useState } from 'react';
import {
  AlertCircle,
  BedDouble,
  Palmtree,
  Plus,
  Wind,
  X,
} from 'lucide-react';
import { RoomCategory, RoomUnit } from '../../types';
import { getAssignedRoomsForCategory } from './categorySafetyUtils';

interface EditCategoryModalProps {
  category: RoomCategory;
  existingCategories: RoomCategory[];
  rooms: RoomUnit[];
  onClose: () => void;
  onSave: (updated: RoomCategory) => Promise<void>;
}

const PRESET_AMENITIES = [
  'Wi-Fi 6',
  'Sea Facing Veranda',
  'Private Balcony',
  'King Bed',
  'Rain Shower',
  'Plunge Pool',
  'Espresso Bar',
  'Climate Ctrl',
  'Direct Beach Deck',
  'Butler Service',
];

const ICON_OPTIONS: Array<{
  value: RoomCategory['iconType'];
  label: string;
  Icon: React.ComponentType<{ className?: string }>;
}> = [
  { value: 'cottage', label: 'Cottage', Icon: Palmtree },
  { value: 'sea-view', label: 'Sea View', Icon: Wind },
  { value: 'suite', label: 'Suite / Villa', Icon: BedDouble },
];

export default function EditCategoryModal({
  category,
  existingCategories,
  rooms,
  onClose,
  onSave,
}: EditCategoryModalProps) {
  const [name, setName] = useState(category.name);
  const [description, setDescription] = useState(category.description);
  const [basePriceStr, setBasePriceStr] = useState(String(category.basePrice));
  const [weekendPriceStr, setWeekendPriceStr] = useState(String(category.weekendPrice));
  const [peakPriceStr, setPeakPriceStr] = useState(String(category.peakPrice));
  const [amenities, setAmenities] = useState<string[]>(category.amenities || []);
  const [amenityInput, setAmenityInput] = useState('');
  const [iconType, setIconType] = useState<RoomCategory['iconType']>(
    category.iconType || 'cottage'
  );
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const assignedRooms = getAssignedRoomsForCategory(category, rooms);
  const isNameChanged =
    name.trim().toLowerCase() !== category.name.trim().toLowerCase();

  const handleAddAmenity = () => {
    const trimmed = amenityInput.trim();
    if (!trimmed) return;
    const exists = amenities.some((a) => a.toLowerCase() === trimmed.toLowerCase());
    if (!exists) {
      setAmenities((prev) => [...prev, trimmed]);
    }
    setAmenityInput('');
  };

  const handleTogglePresetAmenity = (label: string) => {
    const exists = amenities.some((a) => a.toLowerCase() === label.toLowerCase());
    if (exists) {
      setAmenities((prev) => prev.filter((a) => a.toLowerCase() !== label.toLowerCase()));
    } else {
      setAmenities((prev) => [...prev, label]);
    }
  };

  const handleRemoveAmenity = (label: string) => {
    setAmenities((prev) => prev.filter((a) => a !== label));
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);

    const trimmedName = name.trim();
    const trimmedDesc = description.trim();
    const basePrice = Number(basePriceStr);
    const weekendPrice = Number(weekendPriceStr);
    const peakPrice = Number(peakPriceStr);

    if (!trimmedName) {
      setErrorMsg('Category name is required.');
      return;
    }

    const duplicate = existingCategories.some(
      (c) =>
        c.id !== category.id &&
        c.name.trim().toLowerCase() === trimmedName.toLowerCase()
    );
    if (duplicate) {
      setErrorMsg(`Another category named "${trimmedName}" already exists.`);
      return;
    }

    if (!trimmedDesc) {
      setErrorMsg('Category description is required.');
      return;
    }

    if (!Number.isFinite(basePrice) || basePrice <= 0) {
      setErrorMsg('Weekday / base price must be a positive number.');
      return;
    }
    if (!Number.isFinite(weekendPrice) || weekendPrice <= 0) {
      setErrorMsg('Weekend price must be a positive number.');
      return;
    }
    if (!Number.isFinite(peakPrice) || peakPrice <= 0) {
      setErrorMsg('Peak season price must be a positive number.');
      return;
    }

    const updated: RoomCategory = {
      ...category,
      id: category.id, // Explicitly preserve existing document ID
      name: trimmedName,
      description: trimmedDesc,
      basePrice: Math.round(basePrice),
      weekendPrice: Math.round(weekendPrice),
      peakPrice: Math.round(peakPrice),
      amenities,
      iconType,
    };

    setSaving(true);
    try {
      await onSave(updated);
      onClose();
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : 'Unable to save category changes.'
      );
    } finally {
      setSaving(false);
    }
  };

  return (
    <div
      className="fixed inset-0 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center z-50 p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="edit-category-modal-title"
    >
      <div className="bg-white rounded-2xl border border-[#E6EAE7] max-w-lg w-full max-h-[90vh] flex flex-col shadow-2xl overflow-hidden">
        {/* Header */}
        <div className="px-6 py-4 border-b border-[#EFF2F0] flex items-center justify-between bg-[#FAFBF9] shrink-0">
          <div>
            <h3 id="edit-category-modal-title" className="text-base font-bold text-[#17221F]">
              Edit Room Category
            </h3>
            <p className="text-[11px] text-[#66726D] mt-0.5 tabular-nums">
              Preserves category ID <span className="font-mono">{category.id}</span>
            </p>
          </div>
          <button
            type="button"
            aria-label="Close edit category modal"
            onClick={onClose}
            className="p-1.5 rounded-lg text-[#66726D] hover:text-[#17221F] hover:bg-[#EFF2F0] transition-colors cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Form Body */}
        <form onSubmit={handleSubmit} className="p-6 space-y-4 overflow-y-auto text-xs">
          {errorMsg && (
            <div className="p-3 rounded-xl bg-rose-50 border border-rose-200 text-rose-800 flex items-start gap-2">
              <AlertCircle className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" />
              <span>{errorMsg}</span>
            </div>
          )}

          {isNameChanged && assignedRooms.length > 0 && (
            <div className="p-3 rounded-xl bg-amber-50 border border-amber-200 text-amber-900 leading-relaxed">
              <strong className="font-semibold">
                {assignedRooms.length}{' '}
                {assignedRooms.length === 1 ? 'cottage currently uses' : 'cottages currently use'}{' '}
                &ldquo;{category.name}&rdquo;.
              </strong>{' '}
              Renaming this category updates the category record only and will not modify existing
              room or reservation documents.
            </div>
          )}

          {/* Category Name */}
          <div>
            <label
              htmlFor="edit-cat-name"
              className="block text-[11px] font-semibold text-[#4A5550] mb-1.5"
            >
              Category Name *
            </label>
            <input
              id="edit-cat-name"
              type="text"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="e.g. Deluxe Sea Facing"
              className="w-full px-3 py-2 rounded-xl border border-[#DCE2DE] bg-white text-xs font-semibold text-[#17221F] focus:outline-none focus:border-[#004B38]"
              required
            />
          </div>

          {/* Description */}
          <div>
            <label
              htmlFor="edit-cat-desc"
              className="block text-[11px] font-semibold text-[#4A5550] mb-1.5"
            >
              Description *
            </label>
            <textarea
              id="edit-cat-desc"
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              rows={2}
              placeholder="Describe coastal views, layout, and signature guest experience..."
              className="w-full px-3 py-2 rounded-xl border border-[#DCE2DE] bg-white text-xs text-[#17221F] focus:outline-none focus:border-[#004B38] resize-none"
              required
            />
          </div>

          {/* Icon Type */}
          <div>
            <span className="block text-[11px] font-semibold text-[#4A5550] mb-1.5">
              Category Icon
            </span>
            <div className="grid grid-cols-3 gap-2">
              {ICON_OPTIONS.map(({ value, label, Icon }) => {
                const selected = iconType === value;
                return (
                  <button
                    key={value}
                    type="button"
                    onClick={() => setIconType(value)}
                    className={`px-3 py-2 rounded-xl border text-xs font-semibold flex items-center justify-center gap-1.5 transition-colors cursor-pointer ${
                      selected
                        ? 'bg-[#004B38] border-[#004B38] text-white'
                        : 'bg-[#FAFBF9] border-[#DCE2DE] text-[#4A5550] hover:border-[#004B38]/50'
                    }`}
                  >
                    <Icon className="w-3.5 h-3.5" />
                    <span>{label}</span>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Pricing Grid */}
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div>
              <label
                htmlFor="edit-cat-base"
                className="block text-[11px] font-semibold text-[#4A5550] mb-1.5"
              >
                Weekday / Base (₹) *
              </label>
              <input
                id="edit-cat-base"
                type="number"
                min="1"
                step="1"
                value={basePriceStr}
                onChange={(e) => setBasePriceStr(e.target.value)}
                className="w-full px-3 py-2 rounded-xl border border-[#DCE2DE] bg-white text-xs font-bold text-[#17221F] tabular-nums focus:outline-none focus:border-[#004B38]"
                required
              />
            </div>

            <div>
              <label
                htmlFor="edit-cat-weekend"
                className="block text-[11px] font-semibold text-[#4A5550] mb-1.5"
              >
                Weekend (₹) *
              </label>
              <input
                id="edit-cat-weekend"
                type="number"
                min="1"
                step="1"
                value={weekendPriceStr}
                onChange={(e) => setWeekendPriceStr(e.target.value)}
                className="w-full px-3 py-2 rounded-xl border border-[#DCE2DE] bg-white text-xs font-bold text-amber-800 tabular-nums focus:outline-none focus:border-[#004B38]"
                required
              />
            </div>

            <div>
              <label
                htmlFor="edit-cat-peak"
                className="block text-[11px] font-semibold text-[#4A5550] mb-1.5"
              >
                Peak Season (₹) *
              </label>
              <input
                id="edit-cat-peak"
                type="number"
                min="1"
                step="1"
                value={peakPriceStr}
                onChange={(e) => setPeakPriceStr(e.target.value)}
                className="w-full px-3 py-2 rounded-xl border border-[#DCE2DE] bg-white text-xs font-bold text-[#004B38] tabular-nums focus:outline-none focus:border-[#004B38]"
                required
              />
            </div>
          </div>

          {/* Amenities Editor */}
          <div>
            <label
              htmlFor="edit-cat-amenity-input"
              className="block text-[11px] font-semibold text-[#4A5550] mb-1.5"
            >
              Amenities ({amenities.length})
            </label>

            {amenities.length > 0 && (
              <div className="flex flex-wrap gap-1.5 mb-2.5">
                {amenities.map((item) => (
                  <span
                    key={item}
                    className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-[#F2F6F4] border border-[#D4DFD9] text-[11px] font-semibold text-[#004B38]"
                  >
                    <span>{item}</span>
                    <button
                      type="button"
                      aria-label={`Remove amenity ${item}`}
                      onClick={() => handleRemoveAmenity(item)}
                      className="text-[#004B38]/70 hover:text-rose-700 cursor-pointer"
                    >
                      <X className="w-3 h-3" />
                    </button>
                  </span>
                ))}
              </div>
            )}

            <div className="flex items-center gap-2">
              <input
                id="edit-cat-amenity-input"
                type="text"
                value={amenityInput}
                onChange={(e) => setAmenityInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    handleAddAmenity();
                  }
                }}
                placeholder="Add amenity (e.g. Ocean Terrace)..."
                className="flex-1 px-3 py-2 rounded-xl border border-[#DCE2DE] bg-white text-xs text-[#17221F] focus:outline-none focus:border-[#004B38]"
              />
              <button
                type="button"
                onClick={handleAddAmenity}
                className="px-3 py-2 rounded-xl border border-[#DCE2DE] bg-[#FAFBF9] hover:bg-[#EFF2F0] text-[#17221F] font-semibold text-xs flex items-center gap-1 cursor-pointer shrink-0"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>Add</span>
              </button>
            </div>

            <div className="flex flex-wrap gap-1.5 mt-2">
              {PRESET_AMENITIES.map((preset) => {
                const active = amenities.some(
                  (a) => a.toLowerCase() === preset.toLowerCase()
                );
                return (
                  <button
                    key={preset}
                    type="button"
                    onClick={() => handleTogglePresetAmenity(preset)}
                    className={`px-2 py-1 rounded-lg border text-[10px] font-semibold transition-colors cursor-pointer ${
                      active
                        ? 'bg-[#004B38]/10 border-[#004B38]/40 text-[#004B38]'
                        : 'bg-white border-[#E6EAE7] text-[#66726D] hover:border-[#004B38]/30'
                    }`}
                  >
                    {active ? `✓ ${preset}` : `+ ${preset}`}
                  </button>
                );
              })}
            </div>
          </div>

          {/* Actions */}
          <div className="pt-3 border-t border-[#EFF2F0] flex items-center justify-end gap-2.5">
            <button
              type="button"
              disabled={saving}
              onClick={onClose}
              className="px-4 py-2 rounded-xl border border-[#DCE2DE] text-[#4A5550] hover:bg-[#FAFBF9] font-semibold text-xs cursor-pointer disabled:opacity-60"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={saving}
              className="px-4 py-2 rounded-xl bg-[#004B38] hover:bg-[#003A2B] text-white font-semibold text-xs cursor-pointer disabled:opacity-60"
            >
              {saving ? 'Saving...' : 'Save Changes'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
