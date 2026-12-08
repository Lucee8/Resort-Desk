import { 
  BillingInvoice, 
  RevenueMonthlyMetric, 
  BillingSubscriptionUsage, 
  UnbilledStayItem, 
  BankSettlementBatch,
  MyraFinanceAssistantInsight 
} from '../types';

export const initialMonthlyRevenueData: RevenueMonthlyMetric[] = [];

export const initialSubscriptionData: BillingSubscriptionUsage = {
  planName: 'Not Configured',
  billingCycle: '—',
  description: 'Configure your ResortDesk subscription plan.',
  aiMinutesUsed: 0,
  aiMinutesLimit: 0,
  whatsappMessagesUsed: 0,
  whatsappMessagesLimit: 0,
  amountPerYear: 0,
  nextBillingDate: 'Not scheduled',
  autoRenew: false
};

export const initialInvoices: BillingInvoice[] = [];

export const initialUnbilledStays: UnbilledStayItem[] = [];

export const initialBankSettlement: BankSettlementBatch = {
  id: 'set-default',
  batchNumber: '—',
  date: '—',
  settlementDate: 'Not scheduled',
  grossAmount: 0,
  gatewayFee: 0,
  gstOnFee: 0,
  netPayout: 0,
  status: 'Scheduled',
  bankName: 'Not configured',
  accountNumberMasked: '—',
  utrNumber: '—'
};

export const bankSettlementHistory: BankSettlementBatch[] = [];

export const myraFinanceInsights: MyraFinanceAssistantInsight[] = [];

export const initialInvoicesData = initialInvoices;


