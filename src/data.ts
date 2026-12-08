import { 
  Arrival, 
  Departure, 
  HousekeepingTask, 
  MaintenanceAlert, 
  OccupancyDay, 
  ResortStats, 
  Booking, 
  RoomCategory, 
  PropertyAmenity, 
  RoomMaintenanceStatus, 
  GuestCRM,
  MaintenanceTicket,
  Technician,
  RecentlyResolvedMaintenance,
  PredictiveMaintenanceAlert
} from './types';

export const initialBookings: Booking[] = [];

export const initialArrivals: Arrival[] = [];

export const initialDepartures: Departure[] = [];

export const initialHousekeeping: HousekeepingTask[] = [];

export const initialTechnicians: Technician[] = [];

export const initialMaintenanceTickets: MaintenanceTicket[] = [];

export const initialRecentlyResolved: RecentlyResolvedMaintenance[] = [];

export const initialPredictiveAlerts: PredictiveMaintenanceAlert[] = [];

export const initialOccupancyHistory: OccupancyDay[] = [];

export const initialStats: ResortStats = {
  occupancyRate: 0,
  occupancyGrowth: 0,
  revenue: 0,
  revenueGrowth: 0,
  arrivalsTodayCount: 0,
  departuresTodayCount: 0,
  pendingPaymentsAmount: 0
};

export const resortDetails = {
  name: 'Mykonos Cottage',
  branding: 'Mykonos Cottage',
  tagline: 'Boutique Beachfront Sanctuary',
  location: 'Tarkarli, Malvan',
  address: 'Tarkarli Beach Road, Malvan, Sindhudurg, Maharashtra 416606',
  checkInTime: '02:00 PM',
  checkOutTime: '11:00 AM',
  bannerImage: ''
};

export const initialRoomCategories: RoomCategory[] = [];

export const initialPropertyAmenities: PropertyAmenity[] = [];

export const initialRoomMaintenance: RoomMaintenanceStatus[] = [];

export const initialMaintenance: MaintenanceAlert[] = [];

export const initialGuestsCRM: GuestCRM[] = [];



