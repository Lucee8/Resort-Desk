import React, { useState, useMemo } from 'react';
import { 
  Calendar as CalendarIcon, 
  ChevronLeft, 
  ChevronRight, 
  UserCheck, 
  Clock, 
  CheckCircle, 
  AlertTriangle, 
  XCircle, 
  HelpCircle,
  Filter,
  Sparkles,
  Download,
  Users,
  Search
} from 'lucide-react';
import { StaffMember, AttendanceStatus, StaffDepartment } from '../../types';

interface StaffAttendanceTabProps {
  staffList: StaffMember[];
  onOpenBulkAttendance: () => void;
  onSelectStaff: (staff: StaffMember) => void;
  triggerToast: (msg: string) => void;
}

export default function StaffAttendanceTab({
  staffList,
  onOpenBulkAttendance,
  onSelectStaff,
  triggerToast
}: StaffAttendanceTabProps) {
  const now = new Date();
  const [viewYear, setViewYear] = useState<number>(now.getFullYear());
  const [viewMonthIndex, setViewMonthIndex] = useState<number>(now.getMonth());
  const [selectedDate, setSelectedDate] = useState<number>(now.getDate());
  const [selectedDeptFilter, setSelectedDeptFilter] = useState<string>('All');
  const [automateBiometric, setAutomateBiometric] = useState(true);

  const monthDate = new Date(viewYear, viewMonthIndex, 1);
  const currentMonth = monthDate.toLocaleDateString('en-IN', { month: 'long', year: 'numeric' });
  const shortMonth = monthDate.toLocaleDateString('en-IN', { month: 'short' });
  const daysInMonth = new Date(viewYear, viewMonthIndex + 1, 0).getDate();
  // Monday = 0 ... Sunday = 6
  const startDayOffset = (monthDate.getDay() + 6) % 7;

  const isViewingCurrentMonth =
    viewYear === now.getFullYear() && viewMonthIndex === now.getMonth();

  const shiftMonth = (delta: number) => {
    const next = new Date(viewYear, viewMonthIndex + delta, 1);
    setViewYear(next.getFullYear());
    setViewMonthIndex(next.getMonth());
    setSelectedDate(1);
  };

  // Generate calendar dates derived from live staffList counts
  const liveOnDutyCount = staffList.filter((s) => s.status === 'On Duty').length;
  const liveOnLeaveCount = staffList.filter((s) => s.status === 'On Leave').length;

  const calendarDays = useMemo(() => {
    const days = [];
    for (let i = 1; i <= daysInMonth; i++) {
      const isToday = isViewingCurrentMonth && i === now.getDate();
      const dayOfWeek = new Date(viewYear, viewMonthIndex, i).getDay();
      const isSunday = dayOfWeek === 0;

      days.push({
        dateNumber: i,
        isToday,
        isSunday,
        presentCount: isToday ? liveOnDutyCount : 0,
        onLeaveCount: isToday ? liveOnLeaveCount : 0,
      });
    }
    return days;
  }, [daysInMonth, isViewingCurrentMonth, viewYear, viewMonthIndex, liveOnDutyCount, liveOnLeaveCount]);

  // Selected date breakdown derived from live staffList
  const selectedDayStaff = useMemo(() => {
    return staffList
      .map((staff) => {
        let status: AttendanceStatus = 'Present';
        let checkIn = staff.todayShift?.split(' - ')[0] || '09:00 AM';
        let checkOut = staff.todayShift?.split(' - ')[1] || '06:00 PM';
        const overtime = staff.overtimeHours > 0 ? `${staff.overtimeHours}h` : undefined;

        if (staff.status === 'On Leave') {
          status = 'On Leave';
          checkIn = '---';
          checkOut = '---';
        } else if (staff.status === 'Absent') {
          status = 'Absent';
          checkIn = '---';
          checkOut = '---';
        } else if (staff.status === 'Late') {
          status = 'Late';
        } else if (staff.status === 'Off Duty') {
          status = 'Holiday';
          checkIn = '---';
          checkOut = '---';
        }

        return {
          ...staff,
          dayStatus: status,
          dayCheckIn: checkIn,
          dayCheckOut: checkOut,
          dayOvertime: overtime,
        };
      })
      .filter((s) => selectedDeptFilter === 'All' || s.department === selectedDeptFilter);
  }, [staffList, selectedDeptFilter]);

  const presentTotal = selectedDayStaff.filter(s => s.dayStatus === 'Present').length;
  const leaveTotal = selectedDayStaff.filter(s => s.dayStatus === 'On Leave').length;
  const lateTotal = selectedDayStaff.filter(s => s.dayStatus === 'Late').length;
  const absentTotal = selectedDayStaff.filter(s => s.dayStatus === 'Absent').length;

  return (
    <div className="flex flex-col gap-6 font-sans animate-in fade-in duration-200">
      {/* Top Banner & Control Card */}
      <div className="bg-white rounded-2xl p-5 border border-slate-200/80 shadow-sm flex flex-col md:flex-row items-start md:items-center justify-between gap-4">
        <div>
          <div className="flex items-center gap-2">
            <h3 className="font-bold text-lg text-slate-900">Attendance Console</h3>
            <span className="px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-teal-50 text-teal-800 border border-teal-100">
              Live Biometric Synced
            </span>
          </div>
          <p className="text-xs text-slate-500 mt-1">
            Real-time biometric punch logs, geofenced mobile check-ins, and automated leave deductions.
          </p>
        </div>

        <div className="flex items-center gap-3">
          <div className="flex items-center gap-2 bg-slate-50 p-2 px-3 rounded-xl border border-slate-200">
            <button
              type="button"
              onClick={() => {
                setAutomateBiometric(!automateBiometric);
                triggerToast(`Biometric Geofence sync ${!automateBiometric ? 'Activated' : 'Paused'}`);
              }}
              className={`relative inline-flex h-5 w-9 shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors duration-200 ease-in-out focus:outline-none ${
                automateBiometric ? 'bg-teal-800' : 'bg-slate-300'
              }`}
            >
              <span
                className={`pointer-events-none inline-block h-4 w-4 transform rounded-full bg-white shadow ring-0 transition duration-200 ease-in-out ${
                  automateBiometric ? 'translate-x-4' : 'translate-x-0'
                }`}
              />
            </button>
            <span className="text-xs font-bold text-slate-700">Auto Attendance</span>
          </div>

          <button
            id="btn-mark-bulk-att-page"
            onClick={onOpenBulkAttendance}
            className="px-4 py-2 bg-teal-800 hover:bg-teal-900 text-white rounded-xl text-xs font-bold flex items-center gap-1.5 transition-colors shadow-sm cursor-pointer"
          >
            <UserCheck className="w-4 h-4 text-teal-200" />
            <span>Mark Bulk Attendance</span>
          </button>
        </div>
      </div>

      {/* 2-Column Grid: Calendar on Left, Date Inspector on Right */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        
        {/* MONTHLY CALENDAR (lg:col-span-7) */}
        <div className="lg:col-span-7 bg-white rounded-2xl p-5 border border-slate-200/80 shadow-sm flex flex-col gap-4">
          {/* Month Navigator */}
          <div className="flex items-center justify-between pb-3 border-b border-slate-100">
            <div className="flex items-center gap-2">
              <CalendarIcon className="w-5 h-5 text-teal-800" />
              <h4 className="font-bold text-base text-slate-900">{currentMonth}</h4>
            </div>
            <div className="flex items-center gap-1">
              <button 
                onClick={() => shiftMonth(-1)}
                className="p-1.5 hover:bg-slate-100 rounded-lg text-slate-500 cursor-pointer"
              >
                <ChevronLeft className="w-4 h-4" />
              </button>
              <span className="text-xs font-bold text-slate-700 px-2">{currentMonth}</span>
              <button 
                onClick={() => shiftMonth(1)}
                className="p-1.5 hover:bg-slate-100 rounded-lg text-slate-500 cursor-pointer"
              >
                <ChevronRight className="w-4 h-4" />
              </button>
            </div>
          </div>

          {/* Calendar Grid Header */}
          <div className="grid grid-cols-7 gap-1 text-center text-xs font-bold text-slate-400 py-1">
            <span>Mon</span>
            <span>Tue</span>
            <span>Wed</span>
            <span>Thu</span>
            <span>Fri</span>
            <span>Sat</span>
            <span className="text-rose-400">Sun</span>
          </div>

          {/* Calendar Day Tiles */}
          <div className="grid grid-cols-7 gap-1.5">
            {/* Blank leading days */}
            {Array.from({ length: startDayOffset }).map((_, idx) => (
              <div key={`empty-${idx}`} className="h-16 bg-slate-50/40 rounded-xl border border-dashed border-slate-100" />
            ))}

            {/* Actual Days */}
            {calendarDays.map((day) => {
              const isSelected = selectedDate === day.dateNumber;
              return (
                <button
                  key={day.dateNumber}
                  onClick={() => setSelectedDate(day.dateNumber)}
                  className={`h-16 rounded-xl p-1.5 flex flex-col justify-between text-left transition-all cursor-pointer relative border ${
                    isSelected
                      ? 'bg-teal-900 text-white border-teal-950 shadow-md shadow-teal-950/20 ring-2 ring-teal-600/40'
                      : day.isToday
                        ? 'bg-teal-50/60 text-slate-900 border-teal-200'
                        : 'bg-white hover:bg-slate-50 text-slate-800 border-slate-200/70'
                  }`}
                >
                  <div className="flex items-center justify-between w-full">
                    <span className={`text-xs font-black ${isSelected ? 'text-white' : day.isSunday ? 'text-rose-600' : 'text-slate-900'}`}>
                      {day.dateNumber}
                    </span>
                    {day.isToday && (
                      <span className={`text-[8px] font-black uppercase px-1 rounded ${isSelected ? 'bg-white/20 text-white' : 'bg-teal-700 text-white'}`}>
                        Today
                      </span>
                    )}
                  </div>

                  {/* Attendance Indicators */}
                  <div className="flex items-center gap-1 mt-auto">
                    <span 
                      className={`text-[9px] font-bold px-1 rounded ${
                        isSelected ? 'bg-white/20 text-teal-100' : 'bg-emerald-50 text-emerald-700'
                      }`}
                      title={`${day.presentCount} Present`}
                    >
                      {day.presentCount}P
                    </span>
                    {day.onLeaveCount > 0 && (
                      <span 
                        className={`text-[9px] font-bold px-1 rounded ${
                          isSelected ? 'bg-amber-400 text-amber-950' : 'bg-amber-50 text-amber-700'
                        }`}
                        title={`${day.onLeaveCount} on Leave`}
                      >
                        {day.onLeaveCount}L
                      </span>
                    )}
                  </div>
                </button>
              );
            })}
          </div>

          {/* Calendar Legend */}
          <div className="flex flex-wrap items-center justify-between gap-3 pt-3 border-t border-slate-100 text-xs text-slate-500">
            <div className="flex items-center gap-4">
              <span className="flex items-center gap-1.5 font-medium">
                <span className="w-2.5 h-2.5 rounded-full bg-emerald-500"></span> Present
              </span>
              <span className="flex items-center gap-1.5 font-medium">
                <span className="w-2.5 h-2.5 rounded-full bg-amber-500"></span> On Leave
              </span>
              <span className="flex items-center gap-1.5 font-medium">
                <span className="w-2.5 h-2.5 rounded-full bg-orange-500"></span> Late Arrival
              </span>
              <span className="flex items-center gap-1.5 font-medium">
                <span className="w-2.5 h-2.5 rounded-full bg-rose-500"></span> Absent
              </span>
            </div>
            <button
              onClick={() => triggerToast("Monthly attendance report compiled.")}
              className="text-xs font-bold text-teal-800 hover:text-teal-900 flex items-center gap-1 cursor-pointer"
            >
              <Download className="w-3.5 h-3.5" />
              <span>Export Monthly Log</span>
            </button>
          </div>
        </div>

        {/* DATE INSPECTOR & ATTENDANCE ROSTER (lg:col-span-5) */}
        <div className="lg:col-span-5 bg-white rounded-2xl p-5 border border-slate-200/80 shadow-sm flex flex-col gap-4">
          {/* Header */}
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 pb-3 border-b border-slate-100">
            <div>
              <h4 className="font-bold text-base text-slate-900">
                {shortMonth} {selectedDate}, {viewYear} Daily Roster
              </h4>
              <p className="text-xs text-slate-500">
                {isViewingCurrentMonth && selectedDate === now.getDate()
                  ? "Today's Live Attendance Status"
                  : `Attendance Roster for ${shortMonth} ${selectedDate}`}
              </p>
            </div>
            
            {/* Department Filter */}
            <select
              value={selectedDeptFilter}
              onChange={(e) => setSelectedDeptFilter(e.target.value)}
              className="px-2.5 py-1 text-xs font-semibold bg-slate-100 border border-slate-200 rounded-lg text-slate-700 focus:outline-none"
            >
              <option value="All">All Departments</option>
              <option value="Front Desk">Front Desk</option>
              <option value="Kitchen">Kitchen</option>
              <option value="Housekeeping">Housekeeping</option>
              <option value="Maintenance">Maintenance</option>
              <option value="Restaurant">Restaurant</option>
              <option value="Security">Security</option>
            </select>
          </div>

          {/* Quick Metrics for the selected date */}
          <div className="grid grid-cols-4 gap-2">
            <div className="bg-emerald-50 border border-emerald-100 rounded-xl p-2.5 text-center">
              <span className="text-base font-black text-emerald-800">{presentTotal}</span>
              <span className="block text-[10px] font-bold text-emerald-700 uppercase">Present</span>
            </div>
            <div className="bg-amber-50 border border-amber-100 rounded-xl p-2.5 text-center">
              <span className="text-base font-black text-amber-800">{leaveTotal}</span>
              <span className="block text-[10px] font-bold text-amber-700 uppercase">On Leave</span>
            </div>
            <div className="bg-orange-50 border border-orange-100 rounded-xl p-2.5 text-center">
              <span className="text-base font-black text-orange-800">{lateTotal}</span>
              <span className="block text-[10px] font-bold text-orange-700 uppercase">Late</span>
            </div>
            <div className="bg-rose-50 border border-rose-100 rounded-xl p-2.5 text-center">
              <span className="text-base font-black text-rose-800">{absentTotal}</span>
              <span className="block text-[10px] font-bold text-rose-700 uppercase">Absent</span>
            </div>
          </div>

          {/* Scrollable list of staff for selected date */}
          <div className="flex flex-col gap-2 max-h-[380px] overflow-y-auto pr-1">
            {selectedDayStaff.length === 0 ? (
              <div className="py-10 text-center text-xs text-slate-400">
                No staff members in roster yet.
              </div>
            ) : (
            selectedDayStaff.map((staff) => (
              <div
                key={staff.id}
                onClick={() => onSelectStaff(staff)}
                className="p-2.5 bg-slate-50 hover:bg-slate-100/80 rounded-xl border border-slate-100 flex items-center justify-between gap-3 transition-colors cursor-pointer group"
              >
                <div className="flex items-center gap-2.5">
                  <div className={`w-8 h-8 rounded-full ${staff.avatarBg || 'bg-teal-100 text-teal-800'} flex items-center justify-center font-bold text-xs shrink-0`}>
                    {staff.avatar}
                  </div>
                  <div>
                    <p className="font-bold text-xs text-slate-900 group-hover:text-teal-800 transition-colors">
                      {staff.name}
                    </p>
                    <p className="text-[10px] text-slate-500">
                      {staff.role} • {staff.department}
                    </p>
                  </div>
                </div>

                <div className="text-right">
                  {staff.dayStatus === 'Present' ? (
                    <div>
                      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold bg-emerald-50 text-emerald-800 border border-emerald-100">
                        Present
                      </span>
                      <p className="text-[9px] text-slate-400 font-medium mt-0.5">
                        In: {staff.dayCheckIn}
                      </p>
                    </div>
                  ) : staff.dayStatus === 'On Leave' ? (
                    <div>
                      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold bg-amber-50 text-amber-800 border border-amber-100">
                        On Leave
                      </span>
                      <p className="text-[9px] text-amber-700 font-semibold mt-0.5">
                        Approved Leave
                      </p>
                    </div>
                  ) : staff.dayStatus === 'Late' ? (
                    <div>
                      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold bg-orange-50 text-orange-800 border border-orange-100">
                        Late
                      </span>
                      <p className="text-[9px] text-slate-400 font-medium mt-0.5">
                        In: {staff.dayCheckIn}
                      </p>
                    </div>
                  ) : (
                    <div>
                      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold bg-slate-150 text-slate-600 border border-slate-200">
                        Off Duty
                      </span>
                    </div>
                  )}
                </div>
              </div>
            ))
            )}
          </div>

          {/* Quick Mark selected day punch button */}
          <button
            onClick={() => triggerToast(`Attendance verified and locked for ${shortMonth} ${selectedDate}, ${viewYear}.`)}
            className="w-full py-2 bg-slate-100 hover:bg-slate-200 text-slate-800 rounded-xl text-xs font-bold transition-colors cursor-pointer"
          >
            Lock &amp; Verify {shortMonth} {selectedDate} Timesheet
          </button>
        </div>

      </div>
    </div>
  );
}
