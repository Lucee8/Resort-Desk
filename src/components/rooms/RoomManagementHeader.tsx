import React from 'react';
import { Plus, Search, X } from 'lucide-react';

interface RoomManagementHeaderProps {
  totalRooms: number;
  totalCategories: number;
  availableCount: number;
  searchQuery: string;
  onSearchChange: (value: string) => void;
  canManageRooms: boolean;
  onAddCategoryClick: () => void;
  onAddRoomUnitClick: () => void;
}

export default function RoomManagementHeader({
  totalRooms,
  totalCategories,
  availableCount,
  searchQuery,
  onSearchChange,
  canManageRooms,
  onAddCategoryClick,
  onAddRoomUnitClick,
}: RoomManagementHeaderProps) {
  return (
    <div className="flex flex-col lg:flex-row lg:items-end justify-between pb-5 border-b border-[#E5E9E6] gap-4">
      <div className="min-w-0">
        <p className="text-xs font-medium text-[#5F6B66] flex items-center gap-2">
          <span>Mykonos Cottage, Tarkarli</span>
          <span aria-hidden="true">·</span>
          <span className="tabular-nums">
            {totalRooms} {totalRooms === 1 ? 'Cottage' : 'Cottages'}
          </span>
          <span aria-hidden="true">·</span>
          <span className="tabular-nums">
            {totalCategories} {totalCategories === 1 ? 'Category' : 'Categories'}
          </span>
        </p>
        <h1 className="font-serif text-2xl sm:text-[28px] font-semibold tracking-tight text-[#17221F] mt-1">
          Cottages &amp; Room Management
        </h1>
        <p className="text-xs sm:text-[13px] text-[#66726D] mt-1 max-w-2xl">
          Manage cottage availability, seasonal tariff tiers, inventory locks, and property amenities —{' '}
          <span className="font-semibold text-[#004B38] tabular-nums">
            {availableCount} {availableCount === 1 ? 'unit' : 'units'} ready for check-in today
          </span>
          .
        </p>
      </div>

      <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2.5 w-full lg:w-auto shrink-0">
        <div className="relative flex-1 sm:w-64">
          <span className="absolute inset-y-0 left-3 flex items-center pointer-events-none text-[#7A8681]">
            <Search className="w-4 h-4" />
          </span>
          <input
            type="text"
            aria-label="Search cottages, numbers, wings, or categories"
            placeholder="Search cottage, number, or wing..."
            value={searchQuery}
            onChange={(e) => onSearchChange(e.target.value)}
            className="w-full pl-9 pr-8 py-2 rounded-xl border border-[#DCE2DE] bg-white text-xs text-[#17221F] placeholder-[#8A9490] focus:outline-none focus:border-[#004B38] focus:ring-2 focus:ring-[#004B38]/10 transition-colors"
          />
          {searchQuery && (
            <button
              type="button"
              aria-label="Clear room search"
              onClick={() => onSearchChange('')}
              className="absolute inset-y-0 right-2.5 flex items-center text-[#7A8681] hover:text-[#17221F] cursor-pointer"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          )}
        </div>

        {canManageRooms && (
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={onAddRoomUnitClick}
              className="px-4 py-2 bg-[#004B38] hover:bg-[#003A2B] text-white font-semibold text-xs rounded-xl flex items-center justify-center gap-1.5 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              <Plus className="w-4 h-4" />
              <span>Add Room / Cottage Unit</span>
            </button>

            <button
              type="button"
              onClick={onAddCategoryClick}
              className="px-3.5 py-2 bg-white hover:bg-[#F2F6F4] text-[#004B38] border border-[#004B38]/30 font-semibold text-xs rounded-xl flex items-center justify-center gap-1.5 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>Add Category</span>
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
