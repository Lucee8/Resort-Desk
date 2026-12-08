import React, { useState } from 'react';
import { BedDouble, Edit3, Plus, Sparkles, UserCheck, Wrench } from 'lucide-react';
import { Booking, HousekeepingTask, MaintenanceTicket, RoomUnit } from '../../types';
import { formatINR, getTodayISO } from '../../utils/bookingUtils';
import {
  findActiveHousekeepingForRoom,
  findOccupyingBookingForRoom,
  findOpenMaintenanceTicketsForRoom,
  getRoomAvailabilityBadgeStyle,
} from './roomMatchUtils';

interface RoomInventorySectionProps {
  rooms: RoomUnit[];
  filteredRooms: RoomUnit[];
  bookings: Booking[];
  housekeeping: HousekeepingTask[];
  maintenanceTickets: MaintenanceTicket[];
  searchQuery: string;
  onClearSearch: () => void;
  canManageRooms: boolean;
  canUpdateRoomStatus: boolean;
  updatingRoomId: string | null;
  onRoomStatusChange: (room: RoomUnit, nextStatus: RoomUnit['status']) => void;
  onAddRoomUnitClick: () => void;
  onEditRoomUnit: (room: RoomUnit) => void;
  onOpenMaintenanceModule: () => void;
}

interface RoomThumbnailProps {
  room: RoomUnit;
}

function RoomThumbnail({ room }: RoomThumbnailProps) {
  const [imgFailed, setImgFailed] = useState(false);
  const badge = getRoomAvailabilityBadgeStyle(room.status);
  const showImage = Boolean(room.thumbnailUrl) && !imgFailed;

  return (
    <div className="relative h-36 w-full bg-[#EEF2EF] overflow-hidden border-b border-[#E8ECE9]">
      {showImage ? (
        <img
          src={room.thumbnailUrl}
          alt={`${room.roomName} — ${room.categoryName}`}
          referrerPolicy="no-referrer"
          onError={() => setImgFailed(true)}
          className="w-full h-full object-cover"
        />
      ) : (
        <div className="w-full h-full bg-gradient-to-br from-[#004B38]/10 via-[#E7EFEA] to-[#F5F3EE] flex flex-col items-center justify-center text-[#004B38]/70 px-4 text-center">
          <BedDouble className="w-7 h-7 mb-1.5 opacity-75" />
          <span className="text-xs font-semibold text-[#17221F] truncate max-w-full">
            {room.roomName}
          </span>
          <span className="text-[11px] text-[#5F6B66] truncate max-w-full">
            {room.categoryName}
          </span>
        </div>
      )}

      <div className="absolute inset-x-0 bottom-0 h-14 bg-gradient-to-t from-black/55 via-black/20 to-transparent pointer-events-none" />

      <div className="absolute bottom-2.5 left-3 right-3 flex items-center justify-between gap-2">
        <span className="text-[11px] font-semibold text-white tracking-wide drop-shadow-xs tabular-nums">
          Unit {room.roomNumber}
        </span>

        <span
          className={`inline-flex items-center gap-1.5 px-2.5 py-0.5 text-[11px] font-semibold rounded-md border ${badge.badgeClass}`}
        >
          <span className={`w-1.5 h-1.5 rounded-full ${badge.dotClass}`} aria-hidden="true" />
          <span>{badge.label}</span>
        </span>
      </div>
    </div>
  );
}

export default function RoomInventorySection({
  rooms,
  filteredRooms,
  bookings,
  housekeeping,
  maintenanceTickets,
  searchQuery,
  onClearSearch,
  canManageRooms,
  canUpdateRoomStatus,
  updatingRoomId,
  onRoomStatusChange,
  onAddRoomUnitClick,
  onEditRoomUnit,
  onOpenMaintenanceModule,
}: RoomInventorySectionProps) {
  const todayISO = getTodayISO();

  const availableCount = rooms.filter((r) => r.status === 'Available').length;
  const occupiedCount = rooms.filter((r) => r.status === 'Occupied').length;
  const deepCleanCount = rooms.filter((r) => r.status === 'Deep Clean').length;
  const maintenanceCount = rooms.filter((r) => r.status === 'Maintenance').length;

  return (
    <section aria-labelledby="room-inventory-heading">
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-2 mb-4">
        <div>
          <h2 id="room-inventory-heading" className="text-base font-bold text-[#17221F]">
            Room &amp; Cottage Inventory
          </h2>
          <p className="text-xs text-[#66726D] mt-0.5 tabular-nums">
            Showing {filteredRooms.length} of {rooms.length} units
            <span aria-hidden="true"> · </span>
            {availableCount} Available
            <span aria-hidden="true"> · </span>
            {occupiedCount} Occupied
            <span aria-hidden="true"> · </span>
            {deepCleanCount} Deep Clean
            <span aria-hidden="true"> · </span>
            {maintenanceCount} Maintenance
          </p>
        </div>
      </div>

      {filteredRooms.length === 0 ? (
        <div className="bg-white rounded-2xl border border-[#E6EAE7] p-8 text-center">
          <BedDouble className="w-8 h-8 text-[#8A9490] mx-auto mb-2" />
          <p className="text-sm font-semibold text-[#17221F]">
            {rooms.length === 0
              ? 'No cottages or rooms recorded yet'
              : 'No cottages match your current search'}
          </p>
          <p className="text-xs text-[#66726D] mt-1">
            {rooms.length === 0
              ? 'Add physical cottage or room units under your categories to enable live reservations.'
              : 'Try searching by unit number, cottage name, wing, or availability status.'}
          </p>
          <div className="mt-4 flex items-center justify-center gap-2">
            {rooms.length === 0 && canManageRooms && (
              <button
                type="button"
                onClick={onAddRoomUnitClick}
                className="px-4 py-2 text-xs font-semibold text-white bg-[#004B38] hover:bg-[#003A2B] rounded-xl inline-flex items-center gap-1.5 transition-colors cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>Add Room / Cottage Unit</span>
              </button>
            )}
            {searchQuery && (
              <button
                type="button"
                onClick={onClearSearch}
                className="px-3.5 py-1.5 text-xs font-semibold text-[#004B38] bg-[#F2F6F4] hover:bg-[#E4ECE7] border border-[#D4DFD9] rounded-lg transition-colors cursor-pointer"
              >
                Clear search
              </button>
            )}
          </div>
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 2xl:grid-cols-3 gap-4">
          {filteredRooms.map((room) => {
            const activeBooking = findOccupyingBookingForRoom(room, bookings, todayISO);
            const activeHkTask = findActiveHousekeepingForRoom(room, housekeeping);
            const openTickets = findOpenMaintenanceTicketsForRoom(room, maintenanceTickets);
            const primaryTicket = openTickets[0];
            const isUpdating = updatingRoomId === room.id;

            return (
              <article
                key={room.id}
                className="bg-white rounded-2xl border border-[#E6EAE7] overflow-hidden flex flex-col justify-between transition-colors hover:border-[#004B38]/35"
              >
                <div>
                  <RoomThumbnail room={room} />

                  <div className="p-4 flex flex-col gap-3">
                    {/* Title + Nightly Rate */}
                    <div className="flex items-start justify-between gap-3">
                      <div className="min-w-0">
                        <h3 className="text-[15px] font-bold text-[#17221F] truncate">
                          {room.roomName}
                        </h3>
                        <p className="text-xs text-[#5F6B66] mt-0.5 truncate">
                          {room.categoryName}
                          <span aria-hidden="true"> · </span>
                          {room.floorOrWing}
                        </p>
                      </div>

                      <div className="text-right shrink-0">
                        <span className="text-sm font-bold text-[#004B38] tabular-nums">
                          {formatINR(room.ratePerNight)}
                        </span>
                        <span className="text-[11px] text-[#777F7B]">/nt</span>
                      </div>
                    </div>

                    {/* Subtitle & Guest Capacity (unboxed metadata with dot separators) */}
                    <div className="text-xs text-[#5F6B66] flex flex-wrap items-center gap-x-1.5 gap-y-0.5 tabular-nums">
                      <span className="truncate">{room.subtitle}</span>
                      <span aria-hidden="true">·</span>
                      <span className="whitespace-nowrap">
                        {room.maxAdults} {room.maxAdults === 1 ? 'Adult' : 'Adults'},{' '}
                        {room.maxChildren} {room.maxChildren === 1 ? 'Child' : 'Children'}
                      </span>
                    </div>

                    {/* Amenities preview */}
                    {room.amenities && room.amenities.length > 0 && (
                      <p className="text-[11px] text-[#66726D] truncate">
                        {room.amenities.slice(0, 3).join(' · ')}
                        {room.amenities.length > 3 ? ` · +${room.amenities.length - 3} more` : ''}
                      </p>
                    )}

                    {/* Separate Cross-Module Context (Reservation / Housekeeping / Maintenance) */}
                    {(activeBooking || activeHkTask || primaryTicket || room.maintenanceNote) && (
                      <div className="pt-2.5 border-t border-[#EFF2F0] space-y-1.5 text-[11px]">
                        {activeBooking && (
                          <div className="flex items-center justify-between gap-2 text-[#17221F]">
                            <span className="inline-flex items-center gap-1.5 min-w-0 truncate">
                              <UserCheck className="w-3.5 h-3.5 text-[#004B38] shrink-0" />
                              <span className="truncate">
                                Stay: <strong className="font-semibold">{activeBooking.guestName}</strong>
                              </span>
                            </span>
                            <span className="font-semibold text-[#004B38] whitespace-nowrap shrink-0">
                              {activeBooking.bookingStatus}
                            </span>
                          </div>
                        )}

                        {activeHkTask && (
                          <div className="flex items-center justify-between gap-2 text-amber-800">
                            <span className="inline-flex items-center gap-1.5 min-w-0 truncate">
                              <Sparkles className="w-3.5 h-3.5 shrink-0" />
                              <span className="truncate">
                                Housekeeping: {activeHkTask.status}
                                {activeHkTask.assignedTo ? ` · ${activeHkTask.assignedTo}` : ''}
                              </span>
                            </span>
                          </div>
                        )}

                        {(primaryTicket || room.maintenanceNote) && (
                          <button
                            type="button"
                            onClick={onOpenMaintenanceModule}
                            className="w-full text-left flex items-center justify-between gap-2 text-rose-700 hover:text-rose-900 transition-colors cursor-pointer"
                          >
                            <span className="inline-flex items-center gap-1.5 min-w-0 truncate">
                              <Wrench className="w-3.5 h-3.5 shrink-0" />
                              <span className="truncate">
                                {primaryTicket
                                  ? `Ticket: ${primaryTicket.title}`
                                  : `Note: ${room.maintenanceNote}`}
                              </span>
                            </span>
                            {openTickets.length > 1 && (
                              <span className="font-semibold whitespace-nowrap shrink-0 tabular-nums">
                                +{openTickets.length - 1} more
                              </span>
                            )}
                          </button>
                        )}
                      </div>
                    )}
                  </div>
                </div>

                {/* Card Footer: Canonical Unit Availability Control + Edit */}
                <div className="px-4 py-2.5 bg-[#FAFBF9] border-t border-[#ECEFED] flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <span className="text-[11px] font-medium text-[#66726D]">Status</span>
                    <select
                      aria-label={`Availability status for ${room.roomName}`}
                      disabled={isUpdating || !canUpdateRoomStatus}
                      value={room.status}
                      onChange={(e) =>
                        onRoomStatusChange(room, e.target.value as RoomUnit['status'])
                      }
                      className="bg-white border border-[#DCE2DE] rounded-lg px-2.5 py-1 text-xs font-semibold text-[#17221F] focus:outline-none focus:border-[#004B38] cursor-pointer disabled:opacity-60 disabled:cursor-not-allowed"
                    >
                      <option value="Available">Available</option>
                      <option value="Occupied">Occupied</option>
                      <option value="Deep Clean">Deep Clean</option>
                      <option value="Maintenance">Maintenance</option>
                    </select>
                  </div>

                  {canManageRooms && (
                    <button
                      type="button"
                      onClick={() => onEditRoomUnit(room)}
                      aria-label={`Edit ${room.roomName}`}
                      className="px-2.5 py-1 rounded-lg border border-[#DCE2DE] bg-white hover:bg-[#F2F6F4] text-[#004B38] text-[11px] font-semibold inline-flex items-center gap-1 transition-colors cursor-pointer shrink-0"
                    >
                      <Edit3 className="w-3 h-3" />
                      <span>Edit</span>
                    </button>
                  )}
                </div>
              </article>
            );
          })}
        </div>
      )}
    </section>
  );
}
