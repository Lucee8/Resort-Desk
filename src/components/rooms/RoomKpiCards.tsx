import React from 'react';
import { BedDouble, CheckCircle2, KeyRound, Sparkles, Wrench } from 'lucide-react';
import { Booking, HousekeepingTask, MaintenanceTicket, RoomUnit } from '../../types';
import { getTodayISO, isBookingOccupyingDate } from '../../utils/bookingUtils';

interface RoomKpiCardsProps {
  rooms: RoomUnit[];
  bookings: Booking[];
  housekeeping: HousekeepingTask[];
  maintenanceTickets: MaintenanceTicket[];
}

export default function RoomKpiCards({
  rooms,
  bookings,
  housekeeping,
  maintenanceTickets,
}: RoomKpiCardsProps) {
  const todayISO = getTodayISO();
  const totalRooms = rooms.length;

  // Room availability state breakdown (canonical RoomUnit.status)
  const availableCount = rooms.filter((r) => r.status === 'Available').length;
  const occupiedUnitCount = rooms.filter((r) => r.status === 'Occupied').length;
  const deepCleanUnitCount = rooms.filter((r) => r.status === 'Deep Clean').length;
  const maintenanceUnitCount = rooms.filter((r) => r.status === 'Maintenance').length;

  // Separate Booking occupancy today
  const occupiedRoomKeys = new Set<string>();
  let checkedInBookingsToday = 0;
  for (const b of bookings) {
    if (isBookingOccupyingDate(b, todayISO)) {
      occupiedRoomKeys.add(b.roomId || b.roomNumber);
      if (b.bookingStatus === 'Checked-in') {
        checkedInBookingsToday += 1;
      }
    }
  }
  const activeStaysToday =
    totalRooms > 0 ? Math.min(totalRooms, occupiedRoomKeys.size) : occupiedRoomKeys.size;
  const occupancyPct = totalRooms > 0 ? Math.round((activeStaysToday / totalRooms) * 100) : 0;

  // Separate Housekeeping turnover tasks
  const activeHousekeepingCount = housekeeping.filter((t) => t.status !== 'Verified').length;

  // Separate Maintenance tickets
  const openMaintenanceTicketsCount = maintenanceTickets.filter(
    (t) => t.status !== 'Closed' && t.status !== 'Resolved'
  ).length;

  return (
    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-5 gap-3.5 w-full">
      {/* 1. Total Inventory & Live Stay Occupancy */}
      <div className="bg-white rounded-2xl border border-[#E6EAE7] p-4 flex flex-col justify-between">
        <div className="flex items-start justify-between gap-2">
          <div>
            <p className="text-[11px] font-semibold text-[#66726D]">Total Cottages</p>
            <div className="flex items-baseline gap-2 mt-1">
              <span className="text-2xl font-bold text-[#17221F] tabular-nums">{totalRooms}</span>
              <span className="text-xs font-medium text-[#5F6B66] tabular-nums">
                {occupancyPct}% booked
              </span>
            </div>
          </div>
          <div className="w-8 h-8 rounded-lg bg-[#F4F6F4] border border-[#E6EAE7] text-[#004B38] flex items-center justify-center shrink-0">
            <BedDouble className="w-4 h-4" />
          </div>
        </div>
        <div className="mt-3">
          <div className="w-full h-1.5 bg-[#EFF2F0] rounded-full overflow-hidden">
            <div
              className="h-full bg-[#004B38] rounded-full transition-all duration-300"
              style={{ width: `${occupancyPct}%` }}
            />
          </div>
          <p className="text-[11px] text-[#66726D] mt-1.5 tabular-nums">
            {activeStaysToday} active {activeStaysToday === 1 ? 'stay' : 'stays'} today
          </p>
        </div>
      </div>

      {/* 2. Available Units */}
      <div className="bg-white rounded-2xl border border-[#E6EAE7] p-4 flex flex-col justify-between">
        <div className="flex items-start justify-between gap-2">
          <div>
            <p className="text-[11px] font-semibold text-[#66726D]">Available Units</p>
            <div className="flex items-baseline gap-2 mt-1">
              <span className="text-2xl font-bold text-[#004B38] tabular-nums">
                {availableCount}
              </span>
              <span className="text-xs font-medium text-[#5F6B66]">Check-in Ready</span>
            </div>
          </div>
          <div className="w-8 h-8 rounded-lg bg-emerald-50 border border-emerald-200/70 text-[#004B38] flex items-center justify-center shrink-0">
            <CheckCircle2 className="w-4 h-4" />
          </div>
        </div>
        <p className="text-[11px] text-[#66726D] mt-3 tabular-nums">
          {totalRooms > 0 ? Math.round((availableCount / totalRooms) * 100) : 0}% of total
          inventory
        </p>
      </div>

      {/* 3. Occupied Units */}
      <div className="bg-white rounded-2xl border border-[#E6EAE7] p-4 flex flex-col justify-between">
        <div className="flex items-start justify-between gap-2">
          <div>
            <p className="text-[11px] font-semibold text-[#66726D]">Occupied Units</p>
            <div className="flex items-baseline gap-2 mt-1">
              <span className="text-2xl font-bold text-[#17221F] tabular-nums">
                {occupiedUnitCount}
              </span>
              <span className="text-xs font-medium text-[#5F6B66]">In-House</span>
            </div>
          </div>
          <div className="w-8 h-8 rounded-lg bg-sky-50 border border-sky-200/70 text-sky-700 flex items-center justify-center shrink-0">
            <KeyRound className="w-4 h-4" />
          </div>
        </div>
        <p className="text-[11px] text-[#66726D] mt-3 tabular-nums">
          {checkedInBookingsToday} checked-in{' '}
          {checkedInBookingsToday === 1 ? 'reservation' : 'reservations'}
        </p>
      </div>

      {/* 4. Deep Clean & Housekeeping Turnover */}
      <div className="bg-white rounded-2xl border border-[#E6EAE7] p-4 flex flex-col justify-between">
        <div className="flex items-start justify-between gap-2">
          <div>
            <p className="text-[11px] font-semibold text-[#66726D]">Deep Clean</p>
            <div className="flex items-baseline gap-2 mt-1">
              <span className="text-2xl font-bold text-amber-800 tabular-nums">
                {deepCleanUnitCount}
              </span>
              <span className="text-xs font-medium text-[#5F6B66]">Turnover</span>
            </div>
          </div>
          <div className="w-8 h-8 rounded-lg bg-amber-50 border border-amber-200/70 text-amber-700 flex items-center justify-center shrink-0">
            <Sparkles className="w-4 h-4" />
          </div>
        </div>
        <p className="text-[11px] text-[#66726D] mt-3 tabular-nums">
          {activeHousekeepingCount} active housekeeping{' '}
          {activeHousekeepingCount === 1 ? 'task' : 'tasks'}
        </p>
      </div>

      {/* 5. Maintenance Hold */}
      <div className="bg-white rounded-2xl border border-[#E6EAE7] p-4 flex flex-col justify-between">
        <div className="flex items-start justify-between gap-2">
          <div>
            <p className="text-[11px] font-semibold text-[#66726D]">Maintenance Hold</p>
            <div className="flex items-baseline gap-2 mt-1">
              <span className="text-2xl font-bold text-rose-700 tabular-nums">
                {maintenanceUnitCount}
              </span>
              <span className="text-xs font-medium text-[#5F6B66]">Blocked</span>
            </div>
          </div>
          <div className="w-8 h-8 rounded-lg bg-rose-50 border border-rose-200/70 text-rose-700 flex items-center justify-center shrink-0">
            <Wrench className="w-4 h-4" />
          </div>
        </div>
        <p className="text-[11px] text-[#66726D] mt-3 tabular-nums">
          {openMaintenanceTicketsCount} open maintenance{' '}
          {openMaintenanceTicketsCount === 1 ? 'ticket' : 'tickets'}
        </p>
      </div>
    </div>
  );
}
