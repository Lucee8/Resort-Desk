import {
  addDaysISO,
  diffNights,
  formatFullDate,
} from '../src/utils/bookingUtils.ts';
import type { AuthenticatedStaffContext } from './firebaseBridge.ts';
import {
  type AssistantResultCard,
  executeControlledTool,
  findMatchingCategoryName,
  getKolkataTodayISO,
  isValidISODate,
  loadLiveResortSnapshot,
  type RequestSnapshotCache,
} from './bookingAssistantTools.ts';

export interface FastPathResolution {
  intent: string;
  reply: string;
  cards: AssistantResultCard[];
  toolsUsed: string[];
}

const MUTATION_OR_COMPLEX_RE =
  /\b(book|hold|reserve|create|add|make|cancel|modify|edit|update|change|extend|shorten|move|switch|complete|confirm|delete|remove|guest|assign|for\s+\d+\s+guests|mr\.?|mrs\.?|ms\.?)\b/i;

const FOLLOWUP_CONTEXT_RE =
  /^(and|what about|how about|what if|instead|those|that|same|next)\b/i;

const MONTHS: Record<string, number> = {
  jan: 1,
  january: 1,
  feb: 2,
  february: 2,
  mar: 3,
  march: 3,
  apr: 4,
  april: 4,
  may: 5,
  jun: 6,
  june: 6,
  jul: 7,
  july: 7,
  aug: 8,
  august: 8,
  sep: 9,
  sept: 9,
  september: 9,
  oct: 10,
  october: 10,
  nov: 11,
  november: 11,
  dec: 12,
  december: 12,
};

function buildSafeISODate(year: number, month: number, day: number): string | null {
  const iso = `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(
    day
  ).padStart(2, '0')}`;
  return isValidISODate(iso) ? iso : null;
}

function resolveDayMonth(dayNum: number, monthWord: string, todayISO: string, explicitYear?: number): string | null {
  const m = MONTHS[monthWord.toLowerCase()];
  if (!m || dayNum < 1 || dayNum > 31) return null;
  const currentYear = Number(todayISO.slice(0, 4));
  if (explicitYear) {
    return buildSafeISODate(explicitYear, m, dayNum);
  }
  const thisYearCandidate = buildSafeISODate(currentYear, m, dayNum);
  if (!thisYearCandidate) return null;
  if (thisYearCandidate < todayISO) {
    return buildSafeISODate(currentYear + 1, m, dayNum);
  }
  return thisYearCandidate;
}

function parseSimpleStayDates(
  text: string,
  todayISO: string
): { checkInISO: string; checkOutISO: string } | null {
  const lower = text.toLowerCase();

  // 1. Explicit ISO range: YYYY-MM-DD to YYYY-MM-DD
  const isoMatches = text.match(/\b\d{4}-\d{2}-\d{2}\b/g);
  if (isoMatches && isoMatches.length >= 2) {
    const [d1, d2] = isoMatches;
    if (isValidISODate(d1) && isValidISODate(d2) && diffNights(d1, d2) > 0) {
      return { checkInISO: d1, checkOutISO: d2 };
    }
    return null;
  }

  // 2. Explicit Day-Month to Day-Month: "14 Dec to 17 Dec" or "14th December - 17th December"
  const dmRange = lower.match(
    /\b(\d{1,2})(?:st|nd|rd|th)?\s+([a-z]+)(?:\s+(\d{4}))?\s*(?:to|till|until|-|–|—)\s*(\d{1,2})(?:st|nd|rd|th)?\s+([a-z]+)(?:\s+(\d{4}))?\b/i
  );
  if (dmRange) {
    const d1 = resolveDayMonth(
      Number(dmRange[1]),
      dmRange[2],
      todayISO,
      dmRange[3] ? Number(dmRange[3]) : undefined
    );
    const d2 = resolveDayMonth(
      Number(dmRange[4]),
      dmRange[5],
      todayISO,
      dmRange[6] ? Number(dmRange[6]) : undefined
    );
    if (d1 && d2 && diffNights(d1, d2) > 0) {
      return { checkInISO: d1, checkOutISO: d2 };
    }
    return null;
  }

  // 3. Explicit Month-Day to Month-Day: "Dec 14 to Dec 17"
  const mdRange = lower.match(
    /\b([a-z]+)\s+(\d{1,2})(?:st|nd|rd|th)?(?:\s*,?\s*(\d{4}))?\s*(?:to|till|until|-|–|—)\s*([a-z]+)\s+(\d{1,2})(?:st|nd|rd|th)?(?:\s*,?\s*(\d{4}))?\b/i
  );
  if (mdRange && MONTHS[mdRange[1]] && MONTHS[mdRange[4]]) {
    const d1 = resolveDayMonth(
      Number(mdRange[2]),
      mdRange[1],
      todayISO,
      mdRange[3] ? Number(mdRange[3]) : undefined
    );
    const d2 = resolveDayMonth(
      Number(mdRange[5]),
      mdRange[4],
      todayISO,
      mdRange[6] ? Number(mdRange[6]) : undefined
    );
    if (d1 && d2 && diffNights(d1, d2) > 0) {
      return { checkInISO: d1, checkOutISO: d2 };
    }
    return null;
  }

  // 4. Relative day + optional "for N nights"
  const nightsMatch = lower.match(/\bfor\s+(\d{1,2})\s+nights?\b/);
  const nights = nightsMatch ? Math.max(1, Math.min(30, Number(nightsMatch[1]))) : 1;

  if (/\bday after tomorrow\b/.test(lower)) {
    const checkInISO = addDaysISO(todayISO, 2);
    return { checkInISO, checkOutISO: addDaysISO(checkInISO, nights) };
  }
  if (/\btomorrow\b/.test(lower)) {
    const checkInISO = addDaysISO(todayISO, 1);
    return { checkInISO, checkOutISO: addDaysISO(checkInISO, nights) };
  }
  if (/\b(today|tonight)\b/.test(lower)) {
    return { checkInISO: todayISO, checkOutISO: addDaysISO(todayISO, nights) };
  }

  // 5. Single explicit date ("on 14 Dec", "on 2026-12-14")
  if (isoMatches && isoMatches.length === 1 && isValidISODate(isoMatches[0])) {
    return {
      checkInISO: isoMatches[0],
      checkOutISO: addDaysISO(isoMatches[0], nights),
    };
  }

  return null;
}

function extractMatchingCategoryFromQuery(
  query: string,
  categories: Array<{ id?: string; name: string }>,
  rooms: Array<{ categoryId?: string; categoryName: string }>
): { categoryName: string; count: number } | null {
  const lower = query
    .toLowerCase()
    .replace(/\b(cottages?|rooms?|units?)\b/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  // Reject multi-category questions (let Gemini handle multi-category reasoning)
  const knownNames = Array.from(
    new Set([
      ...categories.map((c) => c.name),
      ...rooms.map((r) => r.categoryName),
    ])
  ).filter(Boolean);

  const matchedNames = new Set<string>();
  const sortedNames = [...knownNames].sort((a, b) => b.length - a.length);

  for (const name of sortedNames) {
    const norm = name.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
    if (!norm) continue;
    if (lower.includes(norm)) {
      matchedNames.add(name);
      continue;
    }
    // Common abbreviations/aliases for Mykonos Cottage categories
    const tokens = norm.split(' ').filter((t) => t.length >= 3);
    const primaryToken = tokens[0];
    if (
      primaryToken &&
      primaryToken !== 'alpine' &&
      primaryToken !== 'ac' &&
      new RegExp(`\\b${primaryToken}\\b`, 'i').test(lower)
    ) {
      matchedNames.add(name);
    }
  }

  // Handle "Standard AC" typo alias -> "Standred AC"
  if (/\bstandard\s*ac\b/i.test(query) || /\bstandred\s*ac\b/i.test(query)) {
    const std = findMatchingCategoryName('Standard AC', categories as never, rooms as never);
    if (std) matchedNames.add(std.categoryName);
  }
  if (/\bjacuzzi\b/i.test(query)) {
    const jac = findMatchingCategoryName('Alpine Aura (Jacuzzi)', categories as never, rooms as never);
    if (jac) matchedNames.add(jac.categoryName);
  }
  if (/\bswimming\s*pool\b|\bpool\b/i.test(query)) {
    const pool = findMatchingCategoryName('Alpine Aura (Swimming Pool)', categories as never, rooms as never);
    if (pool) matchedNames.add(pool.categoryName);
  }
  if (/\bmykonos\b/i.test(query)) {
    const mk = findMatchingCategoryName('Mykonos Cottage', categories as never, rooms as never);
    if (mk) matchedNames.add(mk.categoryName);
  }

  if (matchedNames.size > 1) {
    return null;
  }
  if (matchedNames.size === 1) {
    const [categoryName] = Array.from(matchedNames);
    const countMatch = query.match(/\b(\d{1,2})\s+(?:[a-z]+\s+){0,3}(?:rooms?|cottages?|units?)?/i);
    const count =
      countMatch && Number(countMatch[1]) > 0 && Number(countMatch[1]) <= 20
        ? Number(countMatch[1])
        : 1;
    return { categoryName, count };
  }
  return null;
}

/**
 * Deterministic zero-Gemini fast path for clear read-only operational & availability queries.
 * Returns null for ambiguous, multi-category, conversational follow-up, or mutating commands
 * so Gemini handles them with full natural-language understanding.
 */
export async function tryResolveDeterministicFastPath(
  staff: AuthenticatedStaffContext,
  rawMessage: string,
  snapshotCache: RequestSnapshotCache
): Promise<FastPathResolution | null> {
  const msg = rawMessage.trim();
  if (!msg || msg.length > 220) return null;
  if (MUTATION_OR_COMPLEX_RE.test(msg)) return null;
  if (FOLLOWUP_CONTEXT_RE.test(msg)) return null;

  const lower = msg.toLowerCase().replace(/[?!.]+$/g, '').trim();
  const todayISO = getKolkataTodayISO();

  // 1. Today's Arrivals
  if (
    /\b(arrivals?|checking\s*in|check[\s-]?ins?)\b/i.test(lower) &&
    !/\btomorrow\b|\bnext\b|\bweekend\b|\d{4}-\d{2}-\d{2}/i.test(lower)
  ) {
    const outcome = await executeControlledTool(staff, 'getTodayArrivals', {}, snapshotCache);
    const count = Number(outcome.result.count || 0);
    const arrivals = (outcome.result.arrivals || []) as Array<{
      guestName: string;
      bookingCode: string;
      roomSummary: string;
      bookingStatus: string;
    }>;
    const reply =
      count === 0
        ? `There are no arrivals scheduled for today (${formatFullDate(todayISO)}).`
        : `${count} ${count === 1 ? 'guest is' : 'guests are'} scheduled to arrive today (${formatFullDate(
            todayISO
          )}): ${arrivals
            .slice(0, 5)
            .map((a) => `${a.guestName} (#${a.bookingCode.replace(/^#/, '')} · ${a.roomSummary})`)
            .join(', ')}.`;
    return {
      intent: 'today_arrivals',
      reply,
      cards: outcome.cards || [],
      toolsUsed: ['getTodayArrivals'],
    };
  }

  // 2. Today's Departures
  if (
    /\b(departures?|checking\s*out|check[\s-]?outs?)\b/i.test(lower) &&
    !/\btomorrow\b|\bnext\b|\bweekend\b|\d{4}-\d{2}-\d{2}/i.test(lower)
  ) {
    const outcome = await executeControlledTool(staff, 'getTodayDepartures', {}, snapshotCache);
    const count = Number(outcome.result.count || 0);
    const departures = (outcome.result.departures || []) as Array<{
      guestName: string;
      bookingCode: string;
      roomSummary: string;
    }>;
    const reply =
      count === 0
        ? `There are no departures scheduled for today (${formatFullDate(todayISO)}).`
        : `${count} ${count === 1 ? 'booking is' : 'bookings are'} due for check-out today (${formatFullDate(
            todayISO
          )}): ${departures
            .slice(0, 5)
            .map((d) => `${d.guestName} (#${d.bookingCode.replace(/^#/, '')} · ${d.roomSummary})`)
            .join(', ')}.`;
    return {
      intent: 'today_departures',
      reply,
      cards: outcome.cards || [],
      toolsUsed: ['getTodayDepartures'],
    };
  }

  // 3. Current Occupancy
  if (/\b(occupancy|occupied\s+rooms?|how\s+full)\b/i.test(lower)) {
    const outcome = await executeControlledTool(staff, 'getCurrentOccupancy', {}, snapshotCache);
    const total = Number(outcome.result.totalRooms || 0);
    const occ = Number(outcome.result.occupiedRooms || 0);
    const avail = Number(outcome.result.availableRooms || 0);
    const maint = Number(outcome.result.maintenanceRoomsCount || 0);
    const pct = Number(outcome.result.occupancyPct || 0);
    const reply = `Today (${formatFullDate(
      todayISO
    )}): ${occ}/${total} physical units are occupied (${pct}% occupancy), ${avail} vacant & bookable, and ${maint} under maintenance.`;
    return {
      intent: 'current_occupancy',
      reply,
      cards: outcome.cards || [],
      toolsUsed: ['getCurrentOccupancy'],
    };
  }

  // 4. Pending / Quick Holds
  if (/\b(pending|quick\s*holds?|unconfirmed|holds?\s+list)\b/i.test(lower)) {
    const outcome = await executeControlledTool(staff, 'getPendingReservations', {}, snapshotCache);
    const count = Number(outcome.result.count || 0);
    const reply =
      count === 0
        ? 'There are currently no pending reservations or Quick Holds awaiting details.'
        : `Found ${count} active pending / Quick Hold ${count === 1 ? 'booking' : 'bookings'}.`;
    return {
      intent: 'pending_reservations',
      reply,
      cards: outcome.cards || [],
      toolsUsed: ['getPendingReservations'],
    };
  }

  // 5. Maintenance Rooms
  if (/\b(maintenance|blocked\s+rooms?|repair)\b/i.test(lower)) {
    const outcome = await executeControlledTool(staff, 'getMaintenanceRooms', {}, snapshotCache);
    const mCount = Number(outcome.result.maintenanceRoomsCount || 0);
    const tCount = Number(outcome.result.openTicketsCount || 0);
    const reply =
      mCount === 0
        ? `No physical rooms are currently blocked under Maintenance (${tCount} open maintenance ${
            tCount === 1 ? 'ticket' : 'tickets'
          }).`
        : `${mCount} physical ${mCount === 1 ? 'room is' : 'rooms are'} currently under Maintenance with ${tCount} open ${
            tCount === 1 ? 'ticket' : 'tickets'
          }.`;
    return {
      intent: 'maintenance_rooms',
      reply,
      cards: outcome.cards || [],
      toolsUsed: ['getMaintenanceRooms'],
    };
  }

  // 6. Explicit Booking Code Lookup ("RD-2401")
  const rdMatch = msg.match(/#?(RD-\d{3,6})\b/i);
  if (rdMatch) {
    const code = rdMatch[1].toUpperCase();
    const outcome = await executeControlledTool(
      staff,
      'getReservationDetails',
      { bookingCodeOrId: code },
      snapshotCache
    );
    const matchCount = Number(outcome.result.matchCount || 0);
    const reply =
      matchCount === 0
        ? `No reservation found matching #${code}.`
        : `Found ${matchCount} matching ${matchCount === 1 ? 'reservation' : 'reservations'} for #${code}.`;
    return {
      intent: 'reservation_lookup',
      reply,
      cards: outcome.cards || [],
      toolsUsed: ['getReservationDetails'],
    };
  }

  // 7. Straightforward Availability / Vacancy Questions
  const isAvailabilityIntent =
    /\b(availab\w*|vacant|vacancy|free|empty|open\s+rooms?|rooms?\s+left)\b/i.test(lower);
  if (!isAvailabilityIntent) return null;

  // Reject vague multi-room requests ("and") so Gemini can interpret compound requests cleanly
  if (/\band\b/i.test(lower)) return null;

  // Resolve dates: default to today if user asks "how many rooms are available?" without date words
  let stayRange = parseSimpleStayDates(msg, todayISO);
  if (!stayRange) {
    if (
      /\b(weekend|next\s+week|next\s+month|monday|tuesday|wednesday|thursday|friday|saturday|sunday|\d{1,2}\s*[/-]\s*\d{1,2})\b/i.test(
        lower
      )
    ) {
      return null; // Let Gemini parse weekday / weekend / complex date formats accurately
    }
    stayRange = {
      checkInISO: todayISO,
      checkOutISO: addDaysISO(todayISO, 1),
    };
  }

  // Load rooms & categories once into snapshotCache (reused inside checkRoomAvailability!)
  const metaSnapshot = await loadLiveResortSnapshot(staff, {
    includeBookings: false,
    includeTickets: false,
    cache: snapshotCache,
  });

  const catMatch = extractMatchingCategoryFromQuery(
    msg,
    metaSnapshot.categories,
    metaSnapshot.rooms
  );

  // If query named something specific that looks like a category/room we couldn't uniquely match, fall back to Gemini
  const hasSpecificSubject =
    !catMatch &&
    !/^(which|what|how many|are any|any|show|check|list|all|rooms?|cottages?|units?|available|vacant|free|today|tomorrow|tonight|is|are|there|for|the|right|now|\s)+$/i.test(
      lower.replace(/\b\d{4}-\d{2}-\d{2}\b/g, '').trim()
    );
  if (hasSpecificSubject) {
    return null;
  }

  const outcome = await executeControlledTool(
    staff,
    'checkRoomAvailability',
    {
      checkInISO: stayRange.checkInISO,
      checkOutISO: stayRange.checkOutISO,
      ...(catMatch ? { categoryName: catMatch.categoryName, roomCount: catMatch.count } : {}),
    },
    snapshotCache
  );

  const availRooms = (outcome.result.availableRooms || []) as Array<{
    roomName: string;
    categoryName: string;
  }>;
  const totalCandidate = Number(outcome.result.totalCandidatePhysicalUnits || 0);
  const availCount = availRooms.length;
  const dateLabel =
    diffNights(stayRange.checkInISO, stayRange.checkOutISO) === 1
      ? formatFullDate(stayRange.checkInISO)
      : `${formatFullDate(stayRange.checkInISO)} – ${formatFullDate(stayRange.checkOutISO)}`;

  let reply: string;
  if (catMatch) {
    if (totalCandidate === 0) {
      reply = `No physical units are configured under ${catMatch.categoryName} yet.`;
    } else if (availCount === 0) {
      reply = `No ${catMatch.categoryName} units are available for ${dateLabel} (0 of ${totalCandidate} free).`;
    } else if (catMatch.count > availCount) {
      reply = `Only ${availCount} of ${totalCandidate} ${catMatch.categoryName} ${
        availCount === 1 ? 'unit is' : 'units are'
      } available for ${dateLabel} (${availRooms.map((r) => r.roomName).join(', ')}), which is fewer than the ${
        catMatch.count
      } requested.`;
    } else {
      reply = `Yes — ${availCount} of ${totalCandidate} ${catMatch.categoryName} ${
        availCount === 1 ? 'unit is' : 'units are'
      } available for ${dateLabel}: ${availRooms.map((r) => r.roomName).join(', ')}.`;
    }
  } else {
    reply =
      availCount === 0
        ? `All ${totalCandidate} physical rooms are occupied or under maintenance for ${dateLabel}.`
        : `${availCount} of ${totalCandidate} physical rooms are available for ${dateLabel}: ${availRooms
            .slice(0, 8)
            .map((r) => r.roomName)
            .join(', ')}${availRooms.length > 8 ? ` (+${availRooms.length - 8} more)` : ''}.`;
  }

  return {
    intent: catMatch ? 'category_availability' : 'all_availability',
    reply,
    cards: outcome.cards || [],
    toolsUsed: ['checkRoomAvailability'],
  };
}
