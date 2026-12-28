import { cell, isMissing, playerId, academyPlayer } from "./data.js";

const DAY = 86400000;
const YEAR = 365.25 * DAY;

export function spreadsheetDate(value) {
  const text = String(value);
  const google = /^Date\((\d{4}),(\d{1,2}),(\d{1,2})(?:,.*)?\)$/.exec(text);
  const display = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(text);
  const iso = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text);
  const parts = google ? [Number(google[1]), Number(google[2]), Number(google[3])] :
    display ? [Number(display[3]), Number(display[2]) - 1, Number(display[1])] :
    iso ? [Number(iso[1]), Number(iso[2]) - 1, Number(iso[3])] : null;
  if (!parts) return null;
  const date = new Date(Date.UTC(...parts));
  return date.getUTCFullYear() === parts[0] && date.getUTCMonth() === parts[1] && date.getUTCDate() === parts[2]
    ? date.getTime() : null;
}

function dateText(value) {
  const date = new Date(value);
  return `${String(date.getUTCDate()).padStart(2, "0")}/${String(date.getUTCMonth() + 1).padStart(2, "0")}/${date.getUTCFullYear()}`;
}

export function applyCurrentAges(workbook) {
  const timestamp = spreadsheetDate(cell(workbook.Settings.rows[0], workbook.Settings, "Current date").value);
  if (timestamp === null) throw new Error("Settings must contain a valid current in-game date in A5.");
  const current = new Date(timestamp);
  const players = workbook.Players;
  const people = new Map(players.rows.map(row => [playerId(row, players), {
    dob: cell(row, players, "DOB").value,
    age: cell(row, players, "Age Now").value,
  }]));
  for (const table of Object.values(workbook)) {
    if (!Array.isArray(table.columns) || !Array.isArray(table.rows)) continue;
    const ageColumns = table.columns.filter(column => ["Age", "Age Now", "AN"].includes(column.label));
    if (!ageColumns.length) continue;
    for (const row of table.rows) {
      const id = playerId(row, table);
      const person = id ? people.get(id) : null;
      const ownDob = spreadsheetDate(cell(row, table, "DOB").value);
      const dob = ownDob ?? spreadsheetDate(person?.dob);
      let age = cell(row, table, "Age Now").value ?? person?.age ?? null;
      if (dob !== null) {
        const birth = new Date(dob);
        age = current.getUTCFullYear() - birth.getUTCFullYear() -
          (current.getUTCMonth() < birth.getUTCMonth() ||
            (current.getUTCMonth() === birth.getUTCMonth() && current.getUTCDate() < birth.getUTCDate()) ? 1 : 0);
      }
      if (isMissing(age)) age = null;
      for (const column of ageColumns) row[column.key] = { value: age, text: age === null ? "" : String(age) };
    }
  }
}

export function applySeasonEndAges(workbook, seasons) {
  for (const season of seasons) {
    const table = workbook[season];
    let column = table.columns.find(entry => entry.label === "Age at Season End");
    if (!column) {
      column = { key: "__seasonEndAge", label: "Age at Season End", type: "number" };
      table.columns.push(column);
    }
    const year = 2001 + Number(season.split("/")[0]);
    for (const row of table.rows) {
      const id = playerId(row, table);
      const person = !academyPlayer(row, table) && id
        ? workbook.Players.rows.find(entry => playerId(entry, workbook.Players) === id) : null;
      const dob = cell(person, workbook.Players, "DOB").value ?? cell(row, table, "DOB").value;
      if (isMissing(dob)) {
        row[column.key] = { value: null, text: "" };
        continue;
      }
      const timestamp = spreadsheetDate(dob);
      if (timestamp === null) throw new Error(`Invalid DOB for season-end age in ${season}: ${dob}.`);
      const birth = new Date(timestamp);
      const age = year - birth.getUTCFullYear() -
        (birth.getUTCMonth() > 5 || (birth.getUTCMonth() === 5 && birth.getUTCDate() > 30) ? 1 : 0);
      row[column.key] = { value: age, text: String(age) };
    }
  }
}

export function buildMovementHistories(workbook, seasons) {
  const clock = workbook.Settings;
  const currentDate = spreadsheetDate(cell(clock.rows[0], clock, "Current date").value);
  if (currentDate === null) throw new Error("Settings must contain a valid current in-game date in A5.");
  const histories = new Map();
  for (const row of workbook.Players.rows) {
    const id = playerId(row, workbook.Players);
    if (!id) continue;
    histories.set(id, { events: [], totalYears: null, issues: [], currentDate: dateText(currentDate) });
  }
  const text = entry => isMissing(entry.value) ? "-" : entry.text;
  for (const table of [workbook.Players, workbook.Start, ...seasons.map(season => workbook[season])]) {
    for (const row of table.rows) {
      const id = playerId(row, table);
      if (!id) continue;
      if (!histories.has(id)) histories.set(id, { events: [], totalYears: null, issues: [], currentDate: dateText(currentDate) });
      const history = histories.get(id);
      for (const [prefix, kind, clubField] of [["Join", "Joined", "From"], ["Dep", "Departed", "To"]]) {
        const sourceDate = cell(row, table, `${prefix} Date`);
        if (isMissing(sourceDate.value)) continue;
        const date = spreadsheetDate(sourceDate.value);
        if (date === null) {
          history.issues.push(`Invalid ${kind.toLowerCase()} date: ${sourceDate.text}.`);
          continue;
        }
        const event = {
          kind, date, dateText: dateText(date),
          club: text(cell(row, table, `${prefix} ${clubField}`)),
          age: text(cell(row, table, `${prefix} Age`)),
          fee: text(cell(row, table, `${prefix} Fee`)),
          feeValue: cell(row, table, `${prefix} Fee`).value,
          transferType: text(cell(row, table, `${prefix} Type`)),
          yearsActive: null,
        };
        const duplicate = history.events.find(entry => entry.kind === kind && entry.date === date);
        if (duplicate) {
          for (const field of ["club", "age", "fee", "transferType"]) {
            if (duplicate[field] === "-") duplicate[field] = event[field];
          }
          if (isMissing(duplicate.feeValue)) duplicate.feeValue = event.feeValue;
        } else history.events.push(event);
      }
    }
  }
  for (const [id, history] of histories) {
    const recorded = [...history.events];
    for (const departure of recorded.filter(event => event.kind === "Departed" && /loan/i.test(event.transferType))) {
      const duration = /loan\s*(?:(\d+)\s*yr|(\d+)\s*m)\b/i.exec(departure.transferType);
      if (!duration || (duration[2] && Number(duration[2]) !== 6)) {
        history.issues.push(`Loan return date cannot be determined for ${departure.dateText} (${departure.transferType}).`);
        continue;
      }
      const date = new Date(departure.date);
      const seasonStart = date.getUTCFullYear() - (date.getUTCMonth() < 6 ? 1 : 0);
      const returnDate = duration[1] ? Date.UTC(seasonStart + Number(duration[1]), 6, 1) :
        date.getUTCMonth() >= 6 ? Date.UTC(seasonStart + 1, 0, 1) : Date.UTC(seasonStart + 1, 6, 1);
      if (returnDate > currentDate || recorded.some(event =>
        event.date > departure.date && event.date <= returnDate &&
        (event.kind === "Joined" || !/loan/i.test(event.transferType)))) continue;
      const person = workbook.Players.rows.find(row => playerId(row, workbook.Players) === id);
      const birthDate = spreadsheetDate(cell(person, workbook.Players, "DOB").value);
      const birth = birthDate === null ? null : new Date(birthDate);
      const returned = new Date(returnDate);
      const age = birth ? returned.getUTCFullYear() - birth.getUTCFullYear() -
        (returned.getUTCMonth() < birth.getUTCMonth() ||
          (returned.getUTCMonth() === birth.getUTCMonth() && returned.getUTCDate() < birth.getUTCDate()) ? 1 : 0) : null;
      history.events.push({
        kind: "Returned from loan", date: returnDate, dateText: dateText(returnDate),
        club: departure.club, age: age === null ? "-" : String(age), fee: "-",
        transferType: "Loan return", yearsActive: null,
      });
    }
    history.events.sort((a, b) => a.date - b.date || Number(a.kind === "Departed") - Number(b.kind === "Departed"));
    let active = null;
    let total = 0;
    let joined = false;
    for (const event of history.events) {
      if (event.date > currentDate) continue;
      if (event.kind === "Departed") {
        if (active) {
          active.yearsActive = (event.date - active.date) / YEAR;
          total += active.yearsActive;
          active = null;
        } else if (!joined) history.issues.push("A departure is recorded without an earlier joining date.");
      } else {
        if (active) history.issues.push(`The joining date ${event.dateText} overlaps an active spell.`);
        active = event;
        joined = true;
      }
    }
    if (active) {
      active.yearsActive = (currentDate - active.date) / YEAR;
      total += active.yearsActive;
    }
    if (!joined) history.issues.push("No joining date recorded.");
    history.issues = [...new Set(history.issues)];
    if (!history.issues.length) history.totalYears = total;
  }
  return histories;
}

export function movementSeason(date) {
  const value = new Date(date);
  const year = value.getUTCFullYear() - (value.getUTCMonth() < 6 ? 1 : 0);
  return `${String(year % 100).padStart(2, "0")}/${String((year + 1) % 100).padStart(2, "0")}`;
}

export function isFutureSeason(season, currentDate) {
  const match = /^(\d{2})\/\d{2}$/.exec(String(season));
  return match ? Date.UTC(2000 + Number(match[1]), 6, 1) > currentDate : false;
}

export function movementCategory(type) {
  const value = String(type ?? "").trim();
  if (!value || value === "-") return "Unspecified";
  if (/loan/i.test(value)) return /buy|purchase/i.test(value) ? "Loan to buy" : "Loan";
  return ({ transfer: "Transfer", free: "Free", promotion: "Promotion", released: "Released" })[value.toLowerCase()] || value;
}

export function transferFee(raw) {
  const amount = typeof raw === "number" ? raw :
    typeof raw === "string" && /^\s*[€£$]?\s*[\d,]+(?:\.\d+)?\s*$/.test(raw) ? Number(raw.replace(/[€£$,\s]/g, "")) : NaN;
  return Number.isFinite(amount) && amount >= 0 ? amount : null;
}

export function transferNet(events) {
  let total = 0;
  let unknown = 0;
  for (const event of events) {
    if (event.kind === "Returned from loan" || /loan return/i.test(event.transferType)) continue;
    const amount = transferFee(event.feeValue);
    if (amount === null) { unknown++; continue; }
    total += event.kind === "Departed" ? amount : -amount;
  }
  return { total, unknown };
}

export function applyActiveYears(workbook, histories) {
  const players = workbook.Players;
  let column = players.columns.find(column => column.label === "Yrs Active");
  if (!column) {
    column = { key: "__yearsActive", label: "Yrs Active", type: "number" };
    players.columns.push(column);
  }
  for (const row of players.rows) {
    const history = histories.get(playerId(row, players));
    const value = history?.totalYears ?? null;
    row[column.key] = { value, text: value === null ? "" : value.toFixed(1) };
  }
}
