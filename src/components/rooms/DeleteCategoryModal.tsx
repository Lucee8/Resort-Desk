import React, { useMemo, useState } from 'react';
import {
  AlertTriangle,
  BedDouble,
  CalendarClock,
  CheckCircle2,
  ShieldAlert,
  Trash2,
  X,
} from 'lucide-react';
import { Booking, RoomCategory, RoomUnit, StaffAccountRole } from '../../types';
import { analyzeCategoryDeletionSafety } from './categorySafetyUtils';

interface DeleteCategoryModalProps {
  category: RoomCategory;
  rooms: RoomUnit[];
  bookings: Booking[];
  isAdministrator: boolean;
  currentRoleLabel?: StaffAccountRole | null;
  onClose: () => void;
  onConfirmDelete: (categoryId: string) => Promise<void>;
}

export default function DeleteCategoryModal({
  category,
  rooms,
  bookings,
  isAdministrator,
  currentRoleLabel,
  onClose,
  onConfirmDelete,
}: DeleteCategoryModalProps) {
  const [deleting, setDeleting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const analysis = useMemo(
    () => analyzeCategoryDeletionSafety(category, rooms, bookings),
    [category, rooms, bookings]
  );

  const canExecuteDelete = isAdministrator && analysis.isSafeToDelete;

  const handleConfirm = async () => {
    if (!isAdministrator) {
      setErrorMsg('Administrator authorization is required to delete room categories.');
      return;
    }
    if (!analysis.isSafeToDelete) return;
    setErrorMsg(null);
    setDeleting(true);
    try {
      await onConfirmDelete(category.id);
      onClose();
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : 'Unable to delete category from Firestore.'
      );
    } finally {
      setDeleting(false);
    }
  };

  return (
    <div
      className="fixed inset-0 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center z-50 p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="delete-category-modal-title"
    >
      <div className="bg-white rounded-2xl border border-[#E6EAE7] max-w-md w-full shadow-2xl overflow-hidden max-h-[90vh] flex flex-col">
        {/* Header */}
        <div
          className={`px-6 py-4 border-b flex items-center justify-between shrink-0 ${
            canExecuteDelete
              ? 'bg-rose-50/70 border-rose-100'
              : 'bg-amber-50/70 border-amber-100'
          }`}
        >
          <div className="flex items-center gap-2.5 min-w-0">
            {!isAdministrator ? (
              <ShieldAlert className="w-4 h-4 text-rose-700 shrink-0" />
            ) : canExecuteDelete ? (
              <Trash2 className="w-4 h-4 text-rose-700 shrink-0" />
            ) : (
              <AlertTriangle className="w-4 h-4 text-amber-700 shrink-0" />
            )}
            <h3
              id="delete-category-modal-title"
              className="text-sm font-bold text-[#17221F] truncate"
            >
              {!isAdministrator
                ? `Restricted: Delete "${category.name}"`
                : analysis.isSafeToDelete
                ? `Delete "${category.name}"?`
                : `Cannot Delete "${category.name}"`}
            </h3>
          </div>
          <button
            type="button"
            aria-label="Close delete category dialog"
            onClick={onClose}
            className="p-1 rounded-lg text-[#66726D] hover:text-[#17221F] hover:bg-white/70 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Body */}
        <div className="p-6 space-y-4 text-xs overflow-y-auto">
          {errorMsg && (
            <div
              role="alert"
              className="p-3 rounded-xl bg-rose-50 border border-rose-200 text-rose-800"
            >
              {errorMsg}
            </div>
          )}

          {/* Always-visible Category & Dependency Snapshot */}
          <div className="p-3.5 rounded-xl bg-[#FAFBF9] border border-[#E6EAE7] space-y-2 tabular-nums">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[#66726D] font-medium">Category</span>
              <span className="font-bold text-[#17221F] text-right">{category.name}</span>
            </div>
            <div className="flex items-center justify-between gap-2">
              <span className="text-[#66726D] font-medium">Assigned Rooms</span>
              <span
                className={`font-bold ${
                  analysis.assignedRooms.length > 0 ? 'text-amber-800' : 'text-[#004B38]'
                }`}
              >
                {analysis.assignedRooms.length}{' '}
                {analysis.assignedRooms.length === 1 ? 'room' : 'rooms'} assigned
              </span>
            </div>
            <div className="flex items-center justify-between gap-2">
              <span className="text-[#66726D] font-medium">Active / Upcoming Bookings</span>
              <span
                className={`font-bold ${
                  analysis.activeBookings.length > 0 ? 'text-amber-800' : 'text-[#004B38]'
                }`}
              >
                {analysis.activeBookings.length}{' '}
                {analysis.activeBookings.length === 1 ? 'reservation' : 'reservations'}
              </span>
            </div>
            <div className="flex items-center justify-between gap-2">
              <span className="text-[#66726D] font-medium">Historical Records</span>
              <span className="font-semibold text-[#4A5550]">
                {analysis.historicalBookings.length} preserved
              </span>
            </div>
          </div>

          {/* Administrator Role Guard */}
          {!isAdministrator && (
            <div
              role="alert"
              className="p-3.5 rounded-xl bg-rose-50 border border-rose-200 text-rose-950 space-y-1.5 leading-relaxed"
            >
              <p className="font-bold flex items-center gap-1.5 text-rose-800">
                <ShieldAlert className="w-4 h-4 shrink-0" />
                <span>Administrator Authorization Required</span>
              </p>
              <p>
                Only an <strong className="font-semibold">Administrator</strong> can permanently
                delete room categories. Your signed-in role (
                <strong className="font-semibold">{currentRoleLabel || 'Staff'}</strong>) cannot
                delete categories.
              </p>
            </div>
          )}

          {!analysis.isSafeToDelete ? (
            <>
              <div className="p-3.5 rounded-xl bg-amber-50 border border-amber-200 text-amber-950 space-y-2 leading-relaxed">
                {analysis.blockReasons.map((reason, idx) => (
                  <p key={idx} className="font-medium">
                    {reason}
                  </p>
                ))}
              </div>

              {analysis.assignedRooms.length > 0 && (
                <div>
                  <p className="text-[11px] font-semibold text-[#4A5550] mb-1.5 tabular-nums">
                    Assigned Rooms ({analysis.assignedRooms.length})
                  </p>
                  <div className="max-h-32 overflow-y-auto space-y-1.5">
                    {analysis.assignedRooms.map((room) => (
                      <div
                        key={room.id}
                        className="px-3 py-2 rounded-xl bg-[#FAFBF9] border border-[#E6EAE7] flex items-center justify-between gap-2"
                      >
                        <span className="inline-flex items-center gap-2 font-semibold text-[#17221F]">
                          <BedDouble className="w-3.5 h-3.5 text-[#004B38]" />
                          {room.roomName}
                        </span>
                        <span className="text-[11px] text-[#66726D] tabular-nums">
                          Unit {room.roomNumber} · {room.status}
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {analysis.activeBookings.length > 0 && (
                <div>
                  <p className="text-[11px] font-semibold text-[#4A5550] mb-1.5 tabular-nums">
                    Blocking Active / Upcoming Reservations ({analysis.activeBookings.length})
                  </p>
                  <div className="max-h-32 overflow-y-auto space-y-1.5">
                    {analysis.activeBookings.slice(0, 5).map((booking) => (
                      <div
                        key={booking.id}
                        className="px-3 py-2 rounded-xl bg-[#FAFBF9] border border-[#E6EAE7] flex items-center justify-between gap-2"
                      >
                        <span className="inline-flex items-center gap-2 font-semibold text-[#17221F] truncate">
                          <CalendarClock className="w-3.5 h-3.5 text-amber-700 shrink-0" />
                          <span className="truncate">
                            {booking.bookingCode || booking.id} · {booking.guestName}
                          </span>
                        </span>
                        <span className="text-[11px] text-[#66726D] shrink-0">
                          {booking.bookingStatus}
                        </span>
                      </div>
                    ))}
                    {analysis.activeBookings.length > 5 && (
                      <p className="text-[11px] text-[#66726D] pl-1 tabular-nums">
                        +{analysis.activeBookings.length - 5} more active reservations
                      </p>
                    )}
                  </div>
                </div>
              )}

              <p className="text-[11px] text-[#66726D] leading-relaxed">
                To protect live resort records, ResortDesk never automatically reassigns rooms or
                deletes reservations, housekeeping tasks, or maintenance tickets.
              </p>
            </>
          ) : (
            <>
              <div className="p-3.5 rounded-xl bg-emerald-50/70 border border-emerald-200 text-[#17221F] space-y-1.5">
                <p className="font-semibold text-[#004B38] flex items-center gap-1.5">
                  <CheckCircle2 className="w-4 h-4 shrink-0" />
                  <span>Safe to delete — no active dependencies found</span>
                </p>
                <p className="text-[11px] text-[#4A5550] tabular-nums">
                  0 rooms assigned · 0 active or upcoming reservations referencing &ldquo;
                  {category.name}&rdquo;.
                </p>
              </div>

              <div className="text-[11px] text-[#5F6B66] bg-[#FAFBF9] border border-[#E6EAE7] rounded-xl p-3 leading-relaxed tabular-nums">
                {analysis.historicalBookings.length > 0 ? (
                  <>
                    <strong className="text-[#17221F]">
                      {analysis.historicalBookings.length} historical{' '}
                      {analysis.historicalBookings.length === 1
                        ? 'reservation'
                        : 'reservations'}
                    </strong>{' '}
                    (Checked-out or Cancelled) reference &ldquo;{category.name}&rdquo;. Their
                    saved booking records, room snapshots, and invoices will remain completely
                    intact.
                  </>
                ) : (
                  <>
                    No historical reservations reference &ldquo;{category.name}&rdquo;. Removing
                    this category only removes the <span className="font-mono">roomCategories</span>{' '}
                    document and leaves all rooms, bookings, and invoices untouched.
                  </>
                )}
              </div>

              {isAdministrator && (
                <p className="text-xs text-[#4A5550] leading-relaxed">
                  Are you sure you want to delete{' '}
                  <strong className="text-[#17221F]">{category.name}</strong>? This removes document{' '}
                  <span className="font-mono">{category.id}</span> from{' '}
                  <span className="font-mono">roomCategories</span> and cannot be undone.
                </p>
              )}
            </>
          )}

          {/* Always render Cancel + Delete Category buttons */}
          <div className="pt-3 flex items-center justify-end gap-2.5 border-t border-[#EFF2F0]">
            <button
              type="button"
              disabled={deleting}
              onClick={onClose}
              className="px-4 py-2 rounded-xl border border-[#DCE2DE] text-[#4A5550] hover:bg-[#FAFBF9] font-semibold text-xs cursor-pointer disabled:opacity-60"
            >
              Cancel
            </button>
            <button
              type="button"
              disabled={!canExecuteDelete || deleting}
              onClick={() => void handleConfirm()}
              className="px-4 py-2 rounded-xl bg-rose-700 hover:bg-rose-800 text-white font-semibold text-xs cursor-pointer disabled:bg-slate-200 disabled:text-slate-500 disabled:cursor-not-allowed"
            >
              {deleting ? 'Deleting...' : 'Delete Category'}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
