import { 
  WhatsAppWorkflow, 
  WhatsAppTemplate, 
  WhatsAppMessageLog, 
  MyraAIWorkflowInsight 
} from '../types';

export const initialWhatsAppKPIs = {
  messagesSent: 0,
  messagesSentGrowth: 0,
  deliveryRate: 0,
  deliveryRateGrowth: 0,
  readRate: 0,
  readRateGrowth: 0,
  responseRate: 0,
  responseRateGrowth: 0,
  activeAutomations: 0
};

export const initialWhatsAppTemplates: WhatsAppTemplate[] = [];

export const initialWorkflows: WhatsAppWorkflow[] = [];

export const initialMyraAIInsights: MyraAIWorkflowInsight[] = [];

export const initialMessageLogs: WhatsAppMessageLog[] = [];
