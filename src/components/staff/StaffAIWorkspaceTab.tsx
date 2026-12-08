import React, { useState } from 'react';
import { 
  Sparkles, 
  Send, 
  Bot, 
  User, 
  CheckCircle, 
  Calendar, 
  Users, 
  CreditCard, 
  TrendingUp, 
  AlertCircle,
  Lightbulb,
  ArrowRight
} from 'lucide-react';
import { StaffMember, StaffLeaveRequest, StaffCoverageDay } from '../../types';

interface StaffAIWorkspaceTabProps {
  staffList: StaffMember[];
  leaveRequests: StaffLeaveRequest[];
  weeklyCoverage: StaffCoverageDay[];
  onSelectStaff: (staff: StaffMember) => void;
  triggerToast: (msg: string) => void;
}

interface Message {
  id: string;
  sender: 'ai' | 'user';
  text: string;
  timestamp: string;
  cards?: {
    type: 'staff_list' | 'coverage_alert' | 'cost_projection' | 'appraisal';
    title: string;
    items?: any[];
    actionLabel?: string;
  };
}

export default function StaffAIWorkspaceTab({
  staffList,
  leaveRequests,
  weeklyCoverage,
  onSelectStaff,
  triggerToast
}: StaffAIWorkspaceTabProps) {
  const [messages, setMessages] = useState<Message[]>([
    {
      id: 'm-1',
      sender: 'ai',
      text: `Hello! I am your ResortDesk AI Workforce Intelligence Copilot. I analyze live attendance, performance metrics, shift coverage, and payroll across your ${staffList.length} active staff record${staffList.length === 1 ? '' : 's'}.`,
      timestamp: 'Just now',
    }
  ]);
  const [inputQuery, setInputQuery] = useState('');
  const [isTyping, setIsTyping] = useState(false);

  const suggestedPrompts = [
    "Who is on duty right now?",
    "Who is on leave this week?",
    "Summarize top staff performance",
    "Estimate current monthly payroll",
  ];

  const handleSendMessage = (queryText: string) => {
    if (!queryText.trim()) return;

    const userMsg: Message = {
      id: `u-${Date.now()}`,
      sender: 'user',
      text: queryText,
      timestamp: 'Just now'
    };

    setMessages(prev => [...prev, userMsg]);
    setInputQuery('');
    setIsTyping(true);

    setTimeout(() => {
      setIsTyping(false);
      const q = queryText.toLowerCase();
      let aiResponse: Message;

      if (q.includes('on duty') || q.includes('working') || q.includes('active')) {
        const onDuty = staffList.filter(s => s.status === 'On Duty');
        aiResponse = {
          id: `ai-${Date.now()}`,
          sender: 'ai',
          text:
            staffList.length === 0
              ? 'No staff members are currently registered in Firestore.'
              : `Currently, **${onDuty.length} of ${staffList.length} staff members** are On Duty:`,
          timestamp: 'Just now',
          ...(onDuty.length > 0
            ? {
                cards: {
                  type: 'staff_list',
                  title: `Active Roster (${onDuty.length} On Duty)`,
                  items: onDuty.map(s => ({
                    id: s.id,
                    name: s.name,
                    role: s.role,
                    shift: s.todayShift,
                    dept: s.department
                  }))
                }
              }
            : {})
        };
      } else if (q.includes('leave') || q.includes('absent')) {
        aiResponse = {
          id: `ai-${Date.now()}`,
          sender: 'ai',
          text:
            leaveRequests.length === 0
              ? 'There are currently no pending or approved leave requests on file.'
              : `Here are the ${leaveRequests.length} leave request${leaveRequests.length === 1 ? '' : 's'} currently recorded:`,
          timestamp: 'Just now',
          ...(leaveRequests.length > 0
            ? {
                cards: {
                  type: 'staff_list',
                  title: `Leave Requests (${leaveRequests.length})`,
                  items: leaveRequests.map(l => ({
                    id: l.id,
                    name: l.staffName,
                    role: l.leaveType,
                    shift: `${l.startDate} – ${l.endDate}`,
                    dept: `${l.status} (${l.days} days)`
                  }))
                }
              }
            : {})
        };
      } else if (q.includes('top') || q.includes('appraisal') || q.includes('performance')) {
        const topStaff = [...staffList].sort((a, b) => b.performanceScore - a.performanceScore)[0];
        aiResponse = {
          id: `ai-${Date.now()}`,
          sender: 'ai',
          text: topStaff
            ? `### Top Performer Summary: ${topStaff.name} (${topStaff.role})\n- **Overall Score**: ${topStaff.performanceScore.toFixed(2)} / 5.0\n- **Tasks Completed**: ${topStaff.tasksCompleted} (${topStaff.taskCompletionRate}% completion)\n- **Guest Rating**: ${topStaff.guestRating.toFixed(1)} / 5.0`
            : 'No staff performance records are loaded yet. Add staff members to generate performance summaries.',
          timestamp: 'Just now',
        };
      } else if (q.includes('cost') || q.includes('payroll') || q.includes('simulate') || q.includes('labor')) {
        const totalNetPay = staffList.reduce((sum, s) => sum + (s.netPay || 0), 0);
        const totalOvertime = staffList.reduce((sum, s) => sum + (s.overtimeHours || 0), 0);
        aiResponse = {
          id: `ai-${Date.now()}`,
          sender: 'ai',
          text:
            staffList.length === 0
              ? 'No staff members recorded yet — monthly payroll is currently ₹0.'
              : `### Live Payroll Summary (${staffList.length} Staff)\n- **Total Net Payroll**: ₹${totalNetPay.toLocaleString('en-IN')}\n- **Logged Overtime Hours**: ${totalOvertime} hrs`,
          timestamp: 'Just now'
        };
      } else {
        aiResponse = {
          id: `ai-${Date.now()}`,
          sender: 'ai',
          text: `Evaluated live workforce records for "${queryText}". ${staffList.length} staff profile${staffList.length === 1 ? '' : 's'} and ${leaveRequests.length} leave record${leaveRequests.length === 1 ? '' : 's'} are currently synced from Firestore.`,
          timestamp: 'Just now'
        };
      }

      setMessages(prev => [...prev, aiResponse]);
    }, 600);
  };

  return (
    <div className="flex flex-col gap-6 font-sans animate-in fade-in duration-200">
      {/* Top Banner */}
      <div className="bg-white rounded-2xl p-5 border border-slate-200/80 shadow-sm flex flex-col md:flex-row items-start md:items-center justify-between gap-4">
        <div>
          <div className="flex items-center gap-2">
            <Sparkles className="w-5 h-5 text-amber-500" />
            <h3 className="font-bold text-lg text-slate-900">AI Workforce Intelligence & Natural Query</h3>
          </div>
          <p className="text-xs text-slate-500 mt-1">
            Ask complex operational questions in plain language to get instant answers about resort staffing, payroll forecasts, and shift coverage.
          </p>
        </div>

        <div className="flex items-center gap-2">
          <span className="inline-flex items-center gap-1.5 px-3 py-1 bg-teal-50 text-teal-800 rounded-full text-xs font-bold border border-teal-100">
            <span className="w-2 h-2 rounded-full bg-emerald-500 animate-pulse"></span>
            Gemini 2.5 Pro Active
          </span>
        </div>
      </div>

      {/* Main Chat Interface */}
      <div className="bg-white rounded-2xl border border-slate-200/80 shadow-sm flex flex-col h-[580px] overflow-hidden">
        {/* Messages Scroll Area */}
        <div className="flex-1 p-5 overflow-y-auto flex flex-col gap-4">
          {messages.map((msg) => (
            <div
              key={msg.id}
              className={`flex gap-3 max-w-2xl ${msg.sender === 'user' ? 'ml-auto flex-row-reverse' : ''}`}
            >
              <div className={`w-8 h-8 rounded-full flex items-center justify-center font-bold text-xs shrink-0 ${
                msg.sender === 'ai' ? 'bg-teal-900 text-white' : 'bg-slate-200 text-slate-800'
              }`}>
                {msg.sender === 'ai' ? <Sparkles className="w-4 h-4 text-amber-400" /> : <User className="w-4 h-4" />}
              </div>

              <div className="flex flex-col gap-2">
                <div className={`p-4 rounded-2xl text-xs leading-relaxed ${
                  msg.sender === 'ai' 
                    ? 'bg-slate-50 text-slate-800 border border-slate-200/80 rounded-tl-none' 
                    : 'bg-teal-800 text-white rounded-tr-none'
                }`}>
                  <div className="whitespace-pre-line font-medium">{msg.text}</div>

                  {/* Render Rich Cards if any */}
                  {msg.cards && (
                    <div className="mt-3 bg-white p-3.5 rounded-xl border border-slate-200 text-slate-800 shadow-xs">
                      <p className="font-bold text-xs text-teal-950 pb-2 border-b border-slate-100">
                        {msg.cards.title}
                      </p>
                      
                      <div className="flex flex-col gap-1.5 mt-2">
                        {msg.cards.items?.map((item, idx) => (
                          <div key={idx} className="flex items-center justify-between text-xs py-1">
                            {item.text ? (
                              <span className="text-slate-600">{item.text}</span>
                            ) : (
                              <>
                                <div>
                                  <strong className="text-slate-900">{item.name}</strong>
                                  <span className="text-slate-400 ml-1.5">({item.role})</span>
                                </div>
                                <span className="text-slate-500 font-mono text-[11px]">{item.shift || item.dept}</span>
                              </>
                            )}
                          </div>
                        ))}
                      </div>

                      {msg.cards.actionLabel && (
                        <button
                          onClick={() => triggerToast(`AI Action completed: ${msg.cards?.actionLabel}`)}
                          className="w-full mt-3 py-2 bg-teal-800 hover:bg-teal-900 text-white rounded-lg text-xs font-bold transition-colors cursor-pointer"
                        >
                          {msg.cards.actionLabel} →
                        </button>
                      )}
                    </div>
                  )}
                </div>
                <span className="text-[10px] text-slate-400 px-1">{msg.timestamp}</span>
              </div>
            </div>
          ))}

          {isTyping && (
            <div className="flex items-center gap-2 text-slate-400 text-xs italic">
              <div className="w-6 h-6 rounded-full bg-teal-900 text-white flex items-center justify-center">
                <Sparkles className="w-3 h-3 text-amber-400 animate-spin" />
              </div>
              <span>ResortDesk AI is analyzing workforce data...</span>
            </div>
          )}
        </div>

        {/* Suggested Prompts Pills */}
        <div className="p-3 bg-slate-50/70 border-t border-slate-100 flex items-center gap-2 overflow-x-auto">
          <span className="text-[10px] font-bold text-slate-400 uppercase shrink-0">Try asking:</span>
          {suggestedPrompts.map((prompt, i) => (
            <button
              key={i}
              onClick={() => handleSendMessage(prompt)}
              className="px-2.5 py-1 bg-white hover:bg-slate-100 text-slate-700 rounded-lg text-xs font-medium border border-slate-200 shrink-0 transition-colors cursor-pointer"
            >
              {prompt}
            </button>
          ))}
        </div>

        {/* Input Bar */}
        <div className="p-3.5 bg-white border-t border-slate-100 flex items-center gap-2">
          <input
            type="text"
            value={inputQuery}
            onChange={(e) => setInputQuery(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && handleSendMessage(inputQuery)}
            placeholder="Ask anything about staff, shifts, payroll, or coverage..."
            className="flex-1 px-4 py-2.5 text-xs bg-slate-50 border border-slate-200 rounded-xl focus:outline-none focus:border-teal-700 focus:bg-white text-slate-800"
          />
          <button
            onClick={() => handleSendMessage(inputQuery)}
            disabled={!inputQuery.trim()}
            className="p-2.5 bg-teal-800 hover:bg-teal-900 disabled:opacity-50 text-white rounded-xl transition-colors cursor-pointer shadow-xs"
          >
            <Send className="w-4 h-4" />
          </button>
        </div>
      </div>
    </div>
  );
}
