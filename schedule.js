// schedule.js

const MEMBERS = ["Saad", "Asim", "Umer"];
const DUTIES  = ["Rotiyan", "Lunch Heat", "Cleaning"];
const DAYS    = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday"];

const ANCHOR_DATE   = "2026-05-25";
const ANCHOR_ASSIGN = ["Saad", "Asim", "Umer"];

function nowPKT() {
  const now = new Date();
  const pktOffset = 5 * 60 * 60 * 1000;
  const utc = now.getTime() + (now.getTimezoneOffset() * 60 * 1000);
  return new Date(utc + pktOffset);
}

// Parse a YYYY-MM-DD string as a PKT midnight date (no timezone shift)
function parseDatePKT(str) {
  const [y, m, d] = str.split("-").map(Number);
  // Construct using UTC but shift by +5 so it represents PKT midnight
  return new Date(Date.UTC(y, m - 1, d, 0, 0, 0) - 5 * 60 * 60 * 1000);
}

function dateOnly(d) {
  // Return a clean date string YYYY-MM-DD from any date object, interpreted in PKT
  const pktOffset = 5 * 60 * 60 * 1000;
  const utc = d.getTime() + (d.getTimezoneOffset() * 60 * 1000);
  const pkt = new Date(utc + pktOffset);
  const y = pkt.getFullYear();
  const m = String(pkt.getMonth() + 1).padStart(2, "0");
  const day = String(pkt.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

function dayOfWeekPKT(d) {
  const pktOffset = 5 * 60 * 60 * 1000;
  const utc = d.getTime() + (d.getTimezoneOffset() * 60 * 1000);
  const pkt = new Date(utc + pktOffset);
  return pkt.getDay(); // 0=Sun,1=Mon,...,6=Sat
}

// Count working days (Mon-Fri, non-holiday) between two date strings (exclusive of from, inclusive of to)
function weekdaysBetween(fromStr, toStr, holidays = []) {
  const holidaySet = new Set(holidays);
  let count = 0;

  // Parse both as plain calendar dates
  const [fy, fm, fd] = fromStr.split("-").map(Number);
  const [ty, tm, td] = toStr.split("-").map(Number);

  const from = new Date(Date.UTC(fy, fm - 1, fd));
  const to   = new Date(Date.UTC(ty, tm - 1, td));
  const step = from <= to ? 1 : -1;

  const cur = new Date(from);
  cur.setUTCDate(cur.getUTCDate() + step); // start day AFTER from

  while (step === 1 ? cur <= to : cur >= to) {
    const y = cur.getUTCFullYear();
    const m = String(cur.getUTCMonth() + 1).padStart(2, "0");
    const d = String(cur.getUTCDate()).padStart(2, "0");
    const str = `${y}-${m}-${d}`;
    const dow = cur.getUTCDay(); // 0=Sun,6=Sat

    // Count only Mon-Fri that are NOT holidays
    if (dow !== 0 && dow !== 6 && !holidaySet.has(str)) {
      count += step;
    }

    cur.setUTCDate(cur.getUTCDate() + step);
  }

  return count;
}

// Raw assignment for a date string — pure rotation, no overrides
function getRawDutyForDateStr(dateStr, holidays = []) {
  const shift = weekdaysBetween(ANCHOR_DATE, dateStr, holidays);
  const assignment = {};
  DUTIES.forEach((duty, dutyIndex) => {
    const anchorIndex = MEMBERS.indexOf(ANCHOR_ASSIGN[dutyIndex]);
    const memberIndex = ((anchorIndex + shift) % MEMBERS.length + MEMBERS.length) % MEMBERS.length;
    assignment[duty] = MEMBERS[memberIndex];
  });
  return assignment;
}

// Same but accepts a Date object
function getRawDutyForDate(date, holidays = []) {
  return getRawDutyForDateStr(dateOnly(date), holidays);
}

// Full assignment — applies absence overrides then duty debt swaps
function getDutyForDate(date, holidays = [], absenceOverrides = {}, dutyDebts = []) {
  const dateStr    = dateOnly(date);
  const assignment = getRawDutyForDateStr(dateStr, holidays);

  // Step 1: absence overrides
  for (const [absent, substitute] of Object.entries(absenceOverrides)) {
    for (const duty in assignment) {
      if (assignment[duty] === absent) {
        assignment[duty] = `${substitute} *(covering ${absent})*`;
      }
    }
  }

  // Step 2: duty debt repayments — only fires on the exact scheduled date
  for (const debt of dutyDebts) {
    if (dateStr === debt.scheduledRepayDate) {
      for (const duty in assignment) {
        if (duty === debt.duty && assignment[duty] === debt.creditor) {
          assignment[duty] = `${debt.debtor} *(repaying ${debt.creditor})*`;
        }
      }
    }
  }

  return assignment;
}

// Find the next date (after afterDateStr) when a member is scheduled for a duty
function findNextDutyDate(member, duty, afterDateStr, holidays = []) {
  const [fy, fm, fd] = afterDateStr.split("-").map(Number);
  const cur = new Date(Date.UTC(fy, fm - 1, fd));
  cur.setUTCDate(cur.getUTCDate() + 1); // start from tomorrow

  for (let i = 0; i < 90; i++) {
    const y   = cur.getUTCFullYear();
    const m   = String(cur.getUTCMonth() + 1).padStart(2, "0");
    const d   = String(cur.getUTCDate()).padStart(2, "0");
    const str = `${y}-${m}-${d}`;
    const dow = cur.getUTCDay();

    if (dow !== 0 && dow !== 6 && !holidays.includes(str)) {
      const raw = getRawDutyForDateStr(str, holidays);
      if (raw[duty] === member) return str;
    }

    cur.setUTCDate(cur.getUTCDate() + 1);
  }
  return null;
}

// Get Mon-Fri date strings for the week containing a given PKT date
function getWeekDateStrings(pktDate) {
  const dow = dayOfWeekPKT(pktDate); // 0=Sun,1=Mon,...
  const diffToMonday = dow === 0 ? -6 : 1 - dow;

  // Get Monday's date string in PKT
  const pktOffset = 5 * 60 * 60 * 1000;
  const utc = pktDate.getTime() + (pktDate.getTimezoneOffset() * 60 * 1000);
  const pktMs = utc + pktOffset;
  const mondayMs = pktMs + diffToMonday * 86400000;
  const monday = new Date(mondayMs);

  const result = [];
  for (let i = 0; i < 5; i++) {
    const d = new Date(mondayMs + i * 86400000);
    const y = d.getUTCFullYear();
    const mo = String(d.getUTCMonth() + 1).padStart(2, "0");
    const dy = String(d.getUTCDate()).padStart(2, "0");
    result.push(`${y}-${mo}-${dy}`);
  }
  return result;
}

// Build full week schedule
function getWeekSchedule(pktDate, holidays = [], overrides = {}, dutyDebts = []) {
  const weekDates = getWeekDateStrings(pktDate);
  const schedule  = {};

  weekDates.forEach((dateStr, i) => {
    const dayName = DAYS[i];
    if ((holidays || []).includes(dateStr)) {
      schedule[dayName] = null;
    } else {
      const dayOverrides = (overrides[dayName] || {});
      // Pass a UTC noon date so no timezone issues
      const [y, m, d] = dateStr.split("-").map(Number);
      const dateObj = new Date(Date.UTC(y, m - 1, d, 12, 0, 0));
      schedule[dayName] = getDutyForDate(dateObj, holidays, dayOverrides, dutyDebts);
    }
  });

  return schedule;
}

function formatSchedule(schedule) {
  let msg = "**📅 This Week's Schedule**\n\n";
  for (const [day, duties] of Object.entries(schedule)) {
    if (duties === null) {
      msg += `**${day}** — 🏖️ Holiday\n\n`;
    } else {
      msg += `**${day}**\n`;
      for (const [duty, member] of Object.entries(duties)) {
        msg += `  ${duty}: ${member}\n`;
      }
      msg += "\n";
    }
  }
  return msg.trim();
}

function formatToday(pktDate, holidays = [], overrides = {}, dutyDebts = []) {
  const dayNames = ["Sunday","Monday","Tuesday","Wednesday","Thursday","Friday","Saturday"];
  const dow      = dayOfWeekPKT(pktDate);
  const dayName  = dayNames[dow];
  const dateStr  = dateOnly(pktDate);

  if (!DAYS.includes(dayName)) return "📅 No duties today — it's the weekend!";
  if ((holidays || []).includes(dateStr)) return `🏖️ Today (${dayName}) is a holiday — no duties!`;

  const [y, m, d] = dateStr.split("-").map(Number);
  const dateObj   = new Date(Date.UTC(y, m - 1, d, 12, 0, 0));
  const duties    = getDutyForDate(dateObj, holidays, overrides, dutyDebts);

  let msg = `**📅 Today's Duties — ${dayName}**\n\n`;
  for (const [duty, member] of Object.entries(duties)) {
    msg += `  **${duty}**: ${member}\n`;
  }
  return msg.trim();
}

module.exports = {
  getWeekSchedule, formatSchedule, formatToday,
  getDutyForDate, getRawDutyForDate, getRawDutyForDateStr,
  findNextDutyDate, dateOnly, dayOfWeekPKT,
  MEMBERS, DUTIES, DAYS
};