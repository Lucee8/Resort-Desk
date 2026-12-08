import React, { useState } from 'react';
import {
  HardDrive,
  ShieldCheck,
  Download,
  FileSpreadsheet,
  AlertTriangle,
  Play,
  Trash2,
  Loader2,
  Database,
} from 'lucide-react';
import { BackupHistoryItem, ResortDeskSettings } from '../../types';

interface BackupDataSectionProps {
  backupHistory: BackupHistoryItem[];
  settingsSnapshot?: ResortDeskSettings;
  onTakeBackup: () => void;
  onClearDemoData?: () => Promise<void>;
  triggerToast?: (msg: string) => void;
}

export default function BackupDataSection({
  backupHistory,
  settingsSnapshot,
  onTakeBackup,
  onClearDemoData,
  triggerToast,
}: BackupDataSectionProps) {
  const [showResetModal, setShowResetModal] = useState(false);
  const [resetConfirmText, setResetConfirmText] = useState('');
  const [isResetting, setIsResetting] = useState(false);

  const handleStartBackup = () => {
    onTakeBackup();
    triggerToast?.('Configuration snapshot logged. Click Save Changes to persist in Firestore.');
  };

  const handleFullExport = (format: 'JSON' | 'CSV') => {
    try {
      const dateStr = new Date().toISOString().slice(0, 10);
      if (format === 'JSON') {
        const payload = JSON.stringify(
          {
            exportedAt: new Date().toISOString(),
            settings: settingsSnapshot || null,
            backups: backupHistory,
          },
          null,
          2
        );
        const blob = new Blob([payload], { type: 'application/json;charset=utf-8;' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `mykonos-resortdesk-settings-${dateStr}.json`;
        a.click();
        URL.revokeObjectURL(url);
      } else {
        const headers = ['ID', 'Timestamp', 'Type', 'Size', 'Storage Location', 'Status'];
        const rows = backupHistory.map((b) =>
          [b.id, b.timestamp, b.type, b.size, b.storageLocation, b.status]
            .map((v) => `"${String(v).replace(/"/g, '""')}"`)
            .join(',')
        );
        const csv = [headers.join(','), ...rows].join('\n');
        const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `mykonos-resortdesk-snapshots-${dateStr}.csv`;
        a.click();
        URL.revokeObjectURL(url);
      }
      triggerToast?.(`Exported property configuration archive in .${format.toLowerCase()} format.`);
    } catch {
      triggerToast?.('Unable to generate export file in browser.');
    }
  };

  const handleConfirmOperationalReset = async () => {
    if (!onClearDemoData || resetConfirmText.trim().toUpperCase() !== 'RESET') return;
    setIsResetting(true);
    try {
      await onClearDemoData();
      setShowResetModal(false);
      setResetConfirmText('');
    } catch (err) {
      triggerToast?.(
        err instanceof Error ? err.message : 'Failed to clear operational Firestore data.'
      );
    } finally {
      setIsResetting(false);
    }
  };

  return (
    <div id="settings-backup-data-section" className="flex flex-col gap-6 max-w-5xl">
      {/* 1. Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <div className="flex items-center gap-2">
            <h2 className="text-base font-bold text-slate-900">Backup, Data Export &amp; Reset</h2>
            <span className="px-2 py-0.5 bg-emerald-50 text-emerald-700 text-[10px] font-bold rounded-full border border-emerald-200 uppercase">
              Cloud Firestore
            </span>
          </div>
          <p className="text-xs text-slate-500 mt-0.5">
            Log configuration snapshots, export settings archives, or reset operational data.
          </p>
        </div>

        <button
          type="button"
          onClick={handleStartBackup}
          className="px-4 py-2 bg-teal-900 hover:bg-teal-950 text-white rounded-xl text-xs font-semibold shadow-2xs transition-all flex items-center gap-2 self-start sm:self-auto cursor-pointer"
        >
          <Play className="w-3.5 h-3.5 text-teal-300 fill-teal-300" />
          <span>Log Snapshot</span>
        </button>
      </div>

      {/* 2. Export & Storage Card */}
      <div className="bg-white border border-slate-200/80 rounded-2xl p-6 shadow-sm flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div className="flex items-start gap-3.5">
          <div className="p-3 bg-teal-50 text-teal-800 rounded-xl shrink-0">
            <ShieldCheck className="w-6 h-6" />
          </div>
          <div>
            <h3 className="text-sm font-bold text-slate-900">Property Configuration Export</h3>
            <p className="text-xs text-slate-500 mt-0.5 max-w-xl">
              Download your live Cloud Firestore property settings and snapshot registry as JSON or CSV for local safekeeping.
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={() => handleFullExport('JSON')}
            className="px-3 py-1.5 border border-slate-200 text-slate-700 rounded-xl text-xs font-semibold hover:bg-slate-50 flex items-center gap-1 cursor-pointer"
          >
            <Download className="w-3.5 h-3.5" />
            <span>Export JSON</span>
          </button>
          <button
            type="button"
            onClick={() => handleFullExport('CSV')}
            className="px-3 py-1.5 border border-slate-200 text-slate-700 rounded-xl text-xs font-semibold hover:bg-slate-50 flex items-center gap-1 cursor-pointer"
          >
            <FileSpreadsheet className="w-3.5 h-3.5" />
            <span>Export CSV</span>
          </button>
        </div>
      </div>

      {/* 3. Snapshot History Table */}
      <div className="bg-white border border-slate-200/80 rounded-2xl shadow-sm overflow-hidden">
        <div className="p-6 pb-4 border-b border-slate-100 flex items-center justify-between">
          <div className="flex items-center gap-2">
            <HardDrive className="w-4 h-4 text-teal-800" />
            <h3 className="text-sm font-bold text-slate-900">
              Snapshot Registry ({backupHistory.length})
            </h3>
          </div>
          <span className="text-[11px] text-slate-400">Stored in settings/resortDesk</span>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead>
              <tr className="bg-slate-50 text-slate-500 uppercase text-[10px] font-bold tracking-wider border-b border-slate-200">
                <th className="py-3 px-6">SNAPSHOT TIMESTAMP</th>
                <th className="py-3 px-4">TYPE</th>
                <th className="py-3 px-4">FORMAT</th>
                <th className="py-3 px-4">STORAGE REGION</th>
                <th className="py-3 px-4">STATUS</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {backupHistory.length === 0 ? (
                <tr>
                  <td colSpan={5} className="py-10 px-6 text-center text-slate-400 text-xs">
                    No snapshots logged yet. Click &ldquo;Log Snapshot&rdquo; to record one.
                  </td>
                </tr>
              ) : (
                backupHistory.map((bk) => (
                  <tr key={bk.id} className="hover:bg-slate-50/60 transition-colors">
                    <td className="py-3.5 px-6 font-semibold text-slate-900">{bk.timestamp}</td>
                    <td className="py-3.5 px-4 text-slate-600 font-medium">{bk.type}</td>
                    <td className="py-3.5 px-4 font-mono text-slate-500">{bk.size}</td>
                    <td className="py-3.5 px-4 text-[11px] text-slate-500">
                      {bk.storageLocation}
                    </td>
                    <td className="py-3.5 px-4">
                      <span className="px-2 py-0.5 bg-emerald-50 text-emerald-700 text-[10px] font-bold rounded-full border border-emerald-200">
                        {bk.status}
                      </span>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* 4. Administrator Operational & Demo Data Reset */}
      {onClearDemoData && (
        <div className="bg-rose-50/60 border border-rose-200 rounded-2xl p-6 shadow-sm flex flex-col md:flex-row md:items-center justify-between gap-4">
          <div className="flex items-start gap-3.5">
            <div className="p-3 bg-rose-100 text-rose-700 rounded-xl shrink-0">
              <Database className="w-6 h-6" />
            </div>
            <div>
              <h3 className="text-sm font-bold text-rose-950">
                Reset Operational &amp; Demo Data (Firestore)
              </h3>
              <p className="text-xs text-rose-800/90 mt-1 max-w-2xl leading-relaxed">
                Permanently clear all operational collections in Cloud Firestore (bookings, guests,
                invoices, payments, rooms, room categories, amenities, calendar blocks,
                housekeeping, maintenance, inventory, staff roster records, reviews, WhatsApp logs,
                and notifications) and reset property settings to clean defaults.
              </p>
              <p className="text-[11px] font-semibold text-rose-700 mt-1.5">
                Preserved intact: Staff authentication accounts, RBAC permissions, and health checks.
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={() => setShowResetModal(true)}
            className="px-4 py-2.5 bg-rose-700 hover:bg-rose-800 text-white rounded-xl text-xs font-bold shadow-sm transition-colors flex items-center gap-2 shrink-0 self-start md:self-center cursor-pointer"
          >
            <Trash2 className="w-3.5 h-3.5" />
            <span>Clear All Operational Data</span>
          </button>
        </div>
      )}

      {/* MODAL: Operational Reset Confirmation */}
      {showResetModal && onClearDemoData && (
        <div className="fixed inset-0 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center z-50 p-4">
          <div className="bg-white rounded-3xl border border-rose-200 shadow-2xl max-w-md w-full p-6">
            <div className="w-12 h-12 rounded-2xl bg-rose-50 text-rose-700 flex items-center justify-center mb-3">
              <AlertTriangle className="w-6 h-6" />
            </div>
            <h3 className="font-bold text-base text-slate-900 mb-2">
              Confirm Firestore Operational Reset
            </h3>
            <p className="text-xs text-slate-600 leading-relaxed mb-3">
              This will delete all live operational documents in Cloud Firestore across bookings,
              rooms, categories, guests, billing, housekeeping, maintenance, inventory, staff roster
              items, reviews, and logs. Staff login accounts and access roles will remain intact.
            </p>
            <div className="mb-4">
              <label className="block text-[11px] font-bold text-slate-700 mb-1.5">
                Type <span className="font-mono text-rose-700">RESET</span> to confirm:
              </label>
              <input
                type="text"
                value={resetConfirmText}
                onChange={(e) => setResetConfirmText(e.target.value)}
                placeholder="RESET"
                className="w-full border border-slate-200 rounded-xl px-3 py-2 text-xs text-slate-900 focus:outline-none focus:border-rose-600 font-mono"
              />
            </div>

            <div className="flex justify-end gap-2 pt-2 border-t border-slate-100">
              <button
                type="button"
                disabled={isResetting}
                onClick={() => {
                  setShowResetModal(false);
                  setResetConfirmText('');
                }}
                className="px-4 py-2 border border-slate-200 text-slate-600 rounded-xl text-xs font-semibold cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => void handleConfirmOperationalReset()}
                disabled={isResetting || resetConfirmText.trim().toUpperCase() !== 'RESET'}
                className="px-4 py-2 bg-rose-700 hover:bg-rose-800 disabled:opacity-50 text-white rounded-xl text-xs font-bold flex items-center gap-2 cursor-pointer"
              >
                {isResetting ? (
                  <>
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    <span>Clearing Firestore...</span>
                  </>
                ) : (
                  <span>Confirm Permanent Reset</span>
                )}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

