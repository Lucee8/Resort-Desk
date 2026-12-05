import React, { useEffect, useRef, useState } from 'react';
import {
  BedDouble,
  ChevronRight,
  Coffee,
  Compass,
  Edit3,
  Flame,
  Lock,
  MoreVertical,
  Palmtree,
  Sparkles,
  Trash2,
  Wifi,
  Wind,
} from 'lucide-react';
import { RoomCategory, RoomUnit } from '../../types';
import { formatINR } from '../../utils/bookingUtils';
import { getAssignedRoomsForCategory } from './categorySafetyUtils';

interface RoomCategoriesSectionProps {
  categories: RoomCategory[];
  filteredCategories: RoomCategory[];
  rooms: RoomUnit[];
  canManageRooms: boolean;
  canDeleteCategories: boolean;
  onViewAllCategories: () => void;
  onEditCategory: (category: RoomCategory) => void;
  onRequestDeleteCategory: (category: RoomCategory) => void;
}

export function renderCategoryIconBadge(type: RoomCategory['iconType'] | string) {
  switch (type) {
    case 'suite':
      return (
        <div className="w-10 h-10 rounded-xl bg-emerald-50 border border-emerald-200/70 flex items-center justify-center text-[#004B38] shrink-0">
          <BedDouble className="w-5 h-5" />
        </div>
      );
    case 'sea-view':
      return (
        <div className="w-10 h-10 rounded-xl bg-sky-50 border border-sky-200/70 flex items-center justify-center text-sky-800 shrink-0">
          <Wind className="w-5 h-5" />
        </div>
      );
    case 'cottage':
      return (
        <div className="w-10 h-10 rounded-xl bg-amber-50 border border-amber-200/70 flex items-center justify-center text-amber-800 shrink-0">
          <Palmtree className="w-5 h-5" />
        </div>
      );
    default:
      return (
        <div className="w-10 h-10 rounded-xl bg-[#F4F6F4] border border-[#E6EAE7] flex items-center justify-center text-[#17221F] shrink-0">
          <Compass className="w-5 h-5" />
        </div>
      );
  }
}

function renderAmenityTagIcon(amenityName: string) {
  const lowercase = amenityName.toLowerCase();
  if (lowercase.includes('wifi') || lowercase.includes('wi-fi')) {
    return <Wifi className="w-3 h-3 text-[#66726D] shrink-0" />;
  }
  if (
    lowercase.includes('pool') ||
    lowercase.includes('bath') ||
    lowercase.includes('shower')
  ) {
    return <Flame className="w-3 h-3 text-[#66726D] shrink-0" />;
  }
  if (
    lowercase.includes('bar') ||
    lowercase.includes('espresso') ||
    lowercase.includes('dining')
  ) {
    return <Coffee className="w-3 h-3 text-[#66726D] shrink-0" />;
  }
  return <Sparkles className="w-3 h-3 text-[#66726D] shrink-0" />;
}

export default function RoomCategoriesSection({
  categories,
  filteredCategories,
  rooms,
  canManageRooms,
  canDeleteCategories,
  onViewAllCategories,
  onEditCategory,
  onRequestDeleteCategory,
}: RoomCategoriesSectionProps) {
  const [openMenuId, setOpenMenuId] = useState<string | null>(null);
  const menuContainerRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!openMenuId) return;

    const handleClickOutside = (event: MouseEvent) => {
      if (
        menuContainerRef.current &&
        !menuContainerRef.current.contains(event.target as Node)
      ) {
        setOpenMenuId(null);
      }
    };

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setOpenMenuId(null);
      }
    };

    document.addEventListener('mousedown', handleClickOutside);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [openMenuId]);

  return (
    <section aria-labelledby="room-categories-heading">
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-2 mb-4">
        <div>
          <h2 id="room-categories-heading" className="text-base font-bold text-[#17221F]">
            Room Categories
          </h2>
          <p className="text-xs text-[#66726D] mt-0.5 tabular-nums">
            Showing {filteredCategories.length} of {categories.length} cottage{' '}
            {categories.length === 1 ? 'category' : 'categories'} · Manage tariff tiers and
            amenities.
          </p>
        </div>

        <button
          type="button"
          onClick={onViewAllCategories}
          className="text-xs font-bold text-[#004B38] hover:text-[#003A2B] flex items-center gap-1 cursor-pointer self-start sm:self-auto"
        >
          <span>View All Categories</span>
          <ChevronRight className="w-3.5 h-3.5" />
        </button>
      </div>

      {filteredCategories.length === 0 ? (
        <div className="bg-white rounded-2xl border border-[#E6EAE7] p-8 text-center">
          <p className="text-sm font-semibold text-[#17221F]">
            {categories.length === 0
              ? 'No room categories configured yet'
              : 'No room categories match your search'}
          </p>
          <p className="text-xs text-[#66726D] mt-1">
            {categories.length === 0
              ? 'Use the Add Category button above to create your first cottage category.'
              : 'Clear or adjust your search filter to see all categories.'}
          </p>
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 2xl:grid-cols-3 gap-4">
          {filteredCategories.map((cat) => {
            const assignedRooms = getAssignedRoomsForCategory(cat, rooms);
            const assignedCount = assignedRooms.length;
            const isMenuOpen = openMenuId === cat.id;
            const amenities = cat.amenities || [];
            const previewAmenities = amenities.slice(0, 4);
            const remainingAmenitiesCount = Math.max(0, amenities.length - 4);

            return (
              <article
                key={cat.id}
                id={`room-cat-card-${cat.id}`}
                className="bg-white rounded-2xl border border-[#E6EAE7] p-5 flex flex-col justify-between transition-colors hover:border-[#004B38]/35 relative"
              >
                <div>
                  {/* Card Top Header: Icon + Assigned Rooms + 3-dot Action Menu */}
                  <div className="flex items-start justify-between gap-3 mb-3.5">
                    <div className="flex items-center gap-3 min-w-0">
                      {renderCategoryIconBadge(cat.iconType)}
                      <div className="min-w-0">
                        <h3 className="text-[15px] font-bold text-[#17221F] truncate">
                          {cat.name}
                        </h3>
                        <p className="text-[11px] font-medium text-[#5F6B66] mt-0.5 tabular-nums">
                          {assignedCount} {assignedCount === 1 ? 'room' : 'rooms'} assigned
                        </p>
                      </div>
                    </div>

                    <div
                      className="relative shrink-0"
                      ref={isMenuOpen ? menuContainerRef : undefined}
                    >
                      <button
                        type="button"
                        aria-label={`Category actions for ${cat.name}`}
                        aria-haspopup="menu"
                        aria-expanded={isMenuOpen}
                        onClick={() =>
                          setOpenMenuId((prev) => (prev === cat.id ? null : cat.id))
                        }
                        className="w-8 h-8 rounded-lg border border-transparent hover:border-[#E6EAE7] hover:bg-[#F7F6F3] flex items-center justify-center text-[#5F6B66] hover:text-[#17221F] transition-colors cursor-pointer"
                      >
                        <MoreVertical className="w-4 h-4" />
                      </button>

                      {isMenuOpen && (
                        <div
                          role="menu"
                          aria-label={`${cat.name} actions`}
                          className="absolute right-0 top-9 z-20 w-48 bg-white rounded-xl border border-[#DCE2DE] shadow-lg py-1.5"
                        >
                          <button
                            type="button"
                            role="menuitem"
                            disabled={!canManageRooms}
                            onClick={() => {
                              setOpenMenuId(null);
                              if (canManageRooms) {
                                onEditCategory(cat);
                              }
                            }}
                            className={`w-full px-3.5 py-2 text-left text-xs font-semibold flex items-center justify-between gap-2 ${
                              canManageRooms
                                ? 'text-[#17221F] hover:bg-[#F4F7F5] cursor-pointer'
                                : 'text-[#8A9490] cursor-not-allowed'
                            }`}
                          >
                            <span className="inline-flex items-center gap-2">
                              <Edit3
                                className={`w-3.5 h-3.5 ${
                                  canManageRooms ? 'text-[#004B38]' : 'text-[#8A9490]'
                                }`}
                              />
                              <span>Edit Category</span>
                            </span>
                            {!canManageRooms && <Lock className="w-3 h-3 text-[#8A9490]" />}
                          </button>

                          <button
                            type="button"
                            role="menuitem"
                            onClick={() => {
                              setOpenMenuId(null);
                              onRequestDeleteCategory(cat);
                            }}
                            className="w-full px-3.5 py-2 text-left text-xs font-semibold text-rose-700 hover:bg-rose-50 flex items-center justify-between gap-2 cursor-pointer"
                          >
                            <span className="inline-flex items-center gap-2">
                              <Trash2 className="w-3.5 h-3.5 text-rose-600" />
                              <span>Delete Category</span>
                            </span>
                            {!canDeleteCategories && (
                              <span className="text-[9px] font-bold uppercase tracking-wider px-1.5 py-0.5 rounded bg-amber-50 text-amber-800 border border-amber-200">
                                Admin
                              </span>
                            )}
                          </button>
                        </div>
                      )}
                    </div>
                  </div>

                  {/* Description */}
                  <p className="text-xs text-[#66726D] leading-relaxed line-clamp-2">
                    {cat.description || 'Coastal Tarkarli cottage segment.'}
                  </p>

                  {/* Amenities Preview */}
                  <div className="mt-3.5">
                    {previewAmenities.length > 0 ? (
                      <div className="flex flex-wrap items-center gap-1.5">
                        {previewAmenities.map((amenity, idx) => (
                          <span
                            key={`${cat.id}-am-${idx}`}
                            className="inline-flex items-center gap-1 px-2 py-1 bg-[#FAFBF9] border border-[#E6EAE7] rounded-lg text-[11px] font-medium text-[#4A5550]"
                          >
                            {renderAmenityTagIcon(amenity)}
                            <span>{amenity}</span>
                          </span>
                        ))}
                        {remainingAmenitiesCount > 0 && (
                          <span className="text-[11px] font-medium text-[#66726D] px-1 tabular-nums">
                            +{remainingAmenitiesCount} more
                          </span>
                        )}
                      </div>
                    ) : (
                      <p className="text-[11px] text-[#8A9490]">No amenities configured</p>
                    )}
                  </div>
                </div>

                {/* Weekday / Weekend / Peak Season Pricing Footer */}
                <div className="grid grid-cols-3 gap-2 pt-3.5 mt-4 border-t border-[#EFF2F0]">
                  <div className="min-w-0">
                    <span className="text-[10px] font-semibold text-[#66726D] block">
                      Weekday
                    </span>
                    <span className="text-sm font-bold text-[#17221F] tabular-nums block mt-0.5 truncate">
                      {formatINR(cat.basePrice)}
                    </span>
                  </div>

                  <div className="min-w-0">
                    <span className="text-[10px] font-semibold text-[#66726D] block">
                      Weekend
                    </span>
                    <span className="text-sm font-bold text-amber-800 tabular-nums block mt-0.5 truncate">
                      {formatINR(cat.weekendPrice)}
                    </span>
                  </div>

                  <div className="min-w-0 text-right">
                    <span className="text-[10px] font-semibold text-[#66726D] block">
                      Peak Season
                    </span>
                    <span className="text-sm font-bold text-[#004B38] tabular-nums block mt-0.5 truncate">
                      {formatINR(cat.peakPrice)}
                    </span>
                  </div>
                </div>
              </article>
            );
          })}
        </div>
      )}
    </section>
  );
}
