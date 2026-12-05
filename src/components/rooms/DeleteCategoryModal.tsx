import React, { useMemo, useState } from 'react';
import { AlertTriangle, BedDouble, CheckCircle2, Trash2, X } from 'lucide-react';
import { Booking, RoomCategory, RoomUnit } from '../../types';
import { analyzeCategoryDeletionSafety } from './categorySafetyUtils';

interface DeleteCategoryModalProps {
  category: RoomCategory;
  rooms: RoomUnit[];
  bookings: Booking[];
  onClose: () => void;
  onConfirmDelete: (categoryId: string) => Promise<void>;
}

export default function DeleteCategoryModal({
  category,
  rooms,
  bookings,
  onClose,
  onConfirmDelete,
}: DeleteCategoryModalProps) {
  const [deleting, setDeleting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const analysis = useMemo(
    () => analyzeCategoryDeletionSafety(category, rooms, bookings),
    [category, rooms, bookings]
  );

  const handleConfirm = async () => {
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
      <div className="bg-white rounded-2xl border border-[#E6EAE7] max-w-md w-full shadow-2xl overflow-hidden">
        {/* Header */}
        <div
          className={`px-6 py-4 border-b flex items-center justify-between ${
            analysis.isSafeToDelete
              ? 'bg-rose-50/70 border-rose-100'
              : 'bg-amber-50/70 border-amber-100'
          }`}
        >
          <div className="flex items-center gap-2.5 min-w-0">
            {analysis.isSafeToDelete ? (
              <Trash2 className="w-4 h-4 text-rose-700 shrink-0" />
            ) : (
              <AlertTriangle className="w-4 h-4 text-amber-700 shrink-0" />
            )}
            <h3
              id="delete-category-modal-title"
              className="text-sm font-bold text-[#17221F] truncate"
            >
              {analysis.isSafeToDelete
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
        <div className="p-6 space-y-4 text-xs">
          {errorMsg && (
            <div className="p-3 rounded-xl bg-rose-50 border border-rose-200 text-rose-800">
              {errorMsg}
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
                  <div className="max-h-36 overflow-y-auto space-y-1.5">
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

              <p className="text-[11px] text-[#66726D] leading-relaxed">
                To protect live resort data, ResortDesk never auto-deletes or modifies rooms,
                reservations, housekeeping tasks, or maintenance tickets.
              </p>

              <div className="pt-2 flex justify-end">
                <button
                  type="button"
                  onClick={onClose}
                  className="px-4 py-2 rounded-xl bg-[#004B38] hover:bg-[#003A2B] text-white font-semibold text-xs cursor-pointer"
                >
                  Close
                </button>
              </div>
            </>
          ) : (
            <>
              <div className="p-3.5 rounded-xl bg-emerald-50/70 border border-emerald-200 text-[#17221F] space-y-1.5">
                <p className="font-semibold text-[#004B38] flex items-center gap-1.5">
                  <CheckCircle2 className="w-4 h-4 shrink-0" />
                  <span>Safe to delete — no active dependencies found</span>
                </p>
                <p className="text-[11px] text-[#4A5550] tabular-nums">
                  0 cottage units assigned · 0 active or upcoming reservations referencing this
                  category.
                </p>
              </div>

              {analysis.historicalBookings.length > 0 && (
                <p className="text-[11px] text-[#5F6B66] bg-[#FAFBF9] border border-[#E6EAE7] rounded-xl p-3 leading-relaxed tabular-nums">
                  {analysis.historicalBookings.length} historical{' '}
                  {analysis.historicalBookings.length === 1
                    ? 'reservation'
                    : 'reservations'}{' '}
                  (Checked-out or Cancelled) reference &ldquo;{category.name}&rdquo;. Their
                  saved booking details and invoices will remain completely intact.
                </p>
              )}

              <p className="text-xs text-[#4A5550] leading-relaxed">
                This will remove <strong className="text-[#17221F]">{category.name}</strong> from
                the <span className="font-mono">roomCategories</span> collection. This action
                cannot be undone.
              </p>

              <div className="pt-2 flex items-center justify-end gap-2.5 border-t border-[#EFF2F0]">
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
                  disabled={deleting}
                  onClick={() => void handleConfirm()}
                  className="px-4 py-2 rounded-xl bg-rose-700 hover:bg-rose-800 text-white font-semibold text-xs cursor-pointer disabled:opacity-60"
                >
                  {deleting ? 'Deleting...' : 'Delete Category'}
                </button>
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
