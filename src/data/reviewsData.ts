import { 
  ReviewItem, 
  SentimentTopicMetric, 
  ReputationSummary, 
  GoogleReviewsIntegrationConfig, 
  ReviewAIInsight 
} from '../types';

export const initialReputationSummary: ReputationSummary = {
  overallScore: 0,
  scoreDelta: 0,
  totalVerifiedReviews: 0,
  newThisWeekCount: 0,
  positivePercentage: 0,
  negativePercentage: 0,
  neutralPercentage: 0,
  responseRate: 0,
  avgResponseTimeHours: 0,
  ratingDistribution: {
    5: 0,
    4: 0,
    3: 0,
    2: 0,
    1: 0
  },
  monthlyTrends: []
};

export const initialSentimentTopics: SentimentTopicMetric[] = [];

export const initialGoogleIntegrationConfig: GoogleReviewsIntegrationConfig = {
  isConnected: false,
  connectedAccount: '',
  businessName: 'Mykonos Cottage, Tarkarli',
  locationId: '',
  placeId: '',
  autoSyncEnabled: false,
  syncFrequencyMinutes: 30,
  lastSyncedAt: 'Never',
  autoReplyEnabled: false,
  autoReplyMinRating: 5,
  autoReplyTone: 'Warm & Hospitable',
  oauthScopes: [
    'https://www.googleapis.com/auth/business.manage',
    'https://www.googleapis.com/auth/userinfo.profile',
    'https://www.googleapis.com/auth/userinfo.email'
  ],
  verifiedLocationAddress: 'Tarkarli Beach Road, Malvan, Sindhudurg, Maharashtra 416606',
  averageGoogleRating: 0,
  totalGoogleReviews: 0
};

export const initialReviewAIInsights: ReviewAIInsight[] = [];

export const initialReviewsList: ReviewItem[] = [];

