import { TIMELINES, HELP, LEADERBOARD_METRICS, POSITION_ORDER, loadWorkbook, cell, playerId, playerRoles, rolesForRecords, profileComparison, isMissing, sortRows, sortSquadRows, seasonLineups, seasonTitles, titleSeasons, formatSeason, academyPlayer, titleCase, awardTitle, youthId, linkedYouthTable, profileChartScale, statisticHighs, positionalRatingGroup } from "./data.js";
import { nationCode, nationFlag, nationName } from "./sandbox/nations.js";
import { competitionGroup, createCellFormatter, ratingStyle } from "./formatting.js";
import { clubPlayersForSandbox } from "./sandbox-roster.js";
import { buildMovementHistories, applyActiveYears, applySeasonEndAges, applyCurrentAges, spreadsheetDate, movementSeason, isFutureSeason, movementCategory, transferFee, transferNet } from "./movements.js";
import { playerSnapshots } from "./season-snapshots.js";

const view = document.querySelector("#view");
const status = document.querySelector("#status");
const errorBox = document.querySelector("#error");
const refresh = document.querySelector("#refresh");
let workbook;
let seasons;
let selectedSeason;
let metric = "Ratings_Timeline";
let query = "";
let playerNames = new Map();
let selectedTotsSeason;
const selectedSquadSources = new Set(["Active squad", "On loan"]);
const selectedRoleSources = new Set(["Active squad", "On loan"]);
let selectedTransferSeason = "All";
const transferTypes = ["Transfer", "Loan", "Loan to buy", "Free", "Promotion", "Released"];
const selectedTransferTypes = new Set(transferTypes.filter(type => type !== "Promotion"));
const selectedMovementDirections = new Set(["Joined", "Departed"]);
const knownTransferTypes = new Set(transferTypes);
let transferSortKey = "date";
let transferSortDirection = "desc";
let selectedRolePosition = "GK";
let selectedRole = "";
let selectedProfilePeriod = "Total";
let selectedProfileMetric = "GL";
let sandboxFrame;
let sandboxRoster;
let movementHistories;
let leaderboardMetric = "AP";
const recordMetrics = LEADERBOARD_METRICS;
let careerHighs;
let seasonHighs;
let singleSeasonHighs;

window.addEventListener("message", event => {
  if (event.origin !== location.origin || event.source !== sandboxFrame?.contentWindow || !sandboxRoster) return;
  if (event.data?.type === "touchline-ready") {
    sandboxFrame.contentWindow.postMessage(sandboxRoster, location.origin);
  } else if (event.data?.type === "touchline-height" && Number.isFinite(event.data.height) &&
             event.data.height >= 400 && event.data.height <= 8000) {
    sandboxFrame.style.height = `${Math.ceil(event.data.height)}px`;
  } else if (event.data?.type === "touchline-dialog") {
    sandboxFrame.scrollIntoView({ block: "start" });
    sandboxFrame.contentWindow.postMessage({ type: "touchline-viewport", height: window.innerHeight }, location.origin);
  }
});

function el(tag, className, text) {
  const element = document.createElement(tag);
  if (className) element.className = className;
  if (text !== undefined) element.textContent = text;
  return element;
}

function stars(value) {
  const count = Number(value);
  if (!Number.isInteger(count) || count < 1 || count > 5) throw new Error(`Invalid star rating: ${value}`);
  const rating = el("span", "star-rating", "\u2605".repeat(count));
  rating.setAttribute("role", "img");
  rating.setAttribute("aria-label", `${count} ${count === 1 ? "star" : "stars"}`);
  return rating;
}

function columnTitle(label) {
  return ({ "Yrs Active": "Years Active", "Age Now": "Age", AN: "Age", "Pl #": "Sq#", "Sq #": "Sq#",
    "Height (cm)": "Height", "Weight (kg)": "Weight", "Champions League": "UCL", "Europa League": "UEL",
    "Conference League": "UECL", "Premier League": "PL", Championship: "CH", "League One": "L1", "League Two": "L2",
    "League Cup": "L. Cup", "League Trophy": "L. Trophy", "Community Shield": "C. Shield" })[label] || awardTitle(formatSeason(label));
}

function displayText(label, text) {
  if (label === "Foot") return ({ R: "Right", L: "Left" })[text.toUpperCase()] || text;
  if (label === "Gen") return ({ Y: "Yes", N: "No" })[text.toUpperCase()] || text;
  return formatSeason(text);
}

function playerPhoto(id, name, className = "mini-headshot") {
  const image = el("img", className);
  image.alt = `Portrait of ${name}`;
  image.loading = "lazy";
  const stem = id && /^\d+$/.test(id) ? id.padStart(3, "0") : "000";
  const sources = [`data/players/${stem}.png`, `data/players/${stem}.PNG`];
  if (stem !== "000") sources.push("data/players/000.png");
  let index = 0;
  image.addEventListener("error", () => {
    if (++index < sources.length) image.src = sources[index];
    else image.replaceWith(el("span", "photo-unavailable", "Photo unavailable"));
  });
  image.src = sources[0];
  return image;
}

function playerIdentity(id, name) {
  const identity = el("span", "table-player");
  identity.append(playerPhoto(id, name), id ? playerLink(id, name) : el("span", "", name));
  return identity;
}

function awardPlayers(entry) {
  if (!entry || isMissing(entry.value)) return el("span", "", "—");
  const group = el("span", "award-players");
  for (const selection of entry.players || [{ text: entry.text, id: null }]) {
    const count = /\s*(\(\d+\))$/.exec(selection.text)?.[1] || "";
    const names = selection.text.replace(/\s*\(\d+\)$/, "").split(/,\s*/);
    for (const name of names) {
      const id = names.length === 1 && selection.id || playerNames.get(name);
      const record = id && findPlayerRow(workbook.Players, id);
      const preferred = record ? cell(record, workbook.Players, "Preferred Name").text : name;
      const identity = playerIdentity(id, preferred);
      if (count) identity.append(el("span", "award-count", count));
      group.append(identity);
    }
  }
  return group;
}

function movementType(label) {
  const loan = /^loan\s*(\d+)\s*(yr|m)$/i.exec(label);
  return loan ? `${loan[1]}-${loan[2].toLowerCase() === "yr" ? "year" : "month"} loan` : label;
}

function movementArrow(event) {
  const departed = event.kind === "Departed";
  const loan = /loan/i.test(event.transferType);
  const label = event.kind === "Returned from loan" ? event.kind : `${event.kind} (${loan ? "loan" : "permanent"})`;
  const arrow = el("span", `movement-arrow ${loan ? "movement-loan" : departed ? "movement-departed" : "movement-joined"}`, departed ? "↓" : "↑");
  arrow.setAttribute("role", "img");
  arrow.setAttribute("aria-label", label);
  arrow.title = label;
  return arrow;
}

function playerLink(id, name) {
  const link = el("a", "player-link", name);
  link.href = `#player/${encodeURIComponent(id)}`;
  return link;
}

function titleIcon(title) {
  const name = ({ UCL: "Champions League", UEL: "Europa League", UECL: "Conference League", "L. Cup": "League Cup", "L. Trophy": "League Trophy", "C. Shield": "Community Shield" })[title] || title;
  if (!competitionGroup(name)) return null;
  const image = el("img", "title-icon");
  image.src = `data/titles/${name.toLowerCase().replaceAll(" ", "-")}.png`;
  image.alt = "";
  image.setAttribute("aria-hidden", "true");
  return image;
}

function playerRows(table) {
  return { ...table, rows: table.rows.filter(row => !isMissing(cell(row, table, "Name").value) || !isMissing(cell(row, table, "Preferred Name").value)) };
}

function playerStatus(row, table) {
  const departureType = cell(row, table, "Dep Type").value;
  if (!isMissing(departureType) && /loan/i.test(String(departureType))) return "On loan";
  if (!isMissing(cell(row, table, "Dep Date").value)) return "Departed";
  if (academyPlayer(row, table)) return "Youth academy";
  return "Active";
}

function recordId(row, table) {
  return playerId(row, table);
}

function findPlayerRow(table, id) {
  return table?.rows.find(row => recordId(row, table) === id);
}

function statusForSeason(id, season) {
  const table = season === "Start" ? workbook.Start : workbook[season];
  const row = findPlayerRow(table, id);
  if (row) return playerStatus(row, table);
  if (season === "Start") return "Not at club";
  return "Not at club";
}

function statusForPlayerTab(row, table) {
  return currentStatus(playerId(row, table));
}

function currentStatus(id) {
  if (!id) return "Departed";
  const latest = workbook[seasons.at(-1)];
  const latestRow = findPlayerRow(latest, id);
  return latestRow ? playerStatus(latestRow, latest) : "Departed";
}

function statusEntry(value) {
  return { value, text: value };
}

function withStatus(table, statusForRow) {
  const key = "__careerStatus";
  const nameIndex = table.columns.findIndex(column => ["Name", "Preferred Name"].includes(column.label));
  const columns = [...table.columns];
  if (!columns.some(column => column.label === "Status")) {
    columns.splice(nameIndex < 0 ? 0 : nameIndex + 1, 0, { key, label: "Status", type: "string" });
  }
  return {
    ...table,
    columns,
    rows: table.rows.map(row => ({ ...row, [key]: statusEntry(statusForRow(row)) })),
  };
}

function withTimelineStatuses(table, idForRow = row => recordId(row, table)) {
  return {
    ...table,
    rows: table.rows.map(row => {
      const id = idForRow(row);
      const statuses = Object.fromEntries(
        table.columns
          .filter(column => /^\d{2}\/\d{2}$/.test(column.label))
          .map(column => [column.key, id ? statusForSeason(id, column.label) : ""])
      );
      return { ...row, __timelineStatuses: statuses };
    }),
  };
}

function statusBadge(label) {
  return el("span", `status-badge status-${label.toLowerCase().replace(/[^a-z]+/g, "-")}`, titleCase(label));
}

function timelineLegend() {
  const legend = el("div", "status-legend");
  for (const label of ["Active", "On loan", "Departed", "Youth academy"]) {
    const item = el("span", "legend-item");
    item.append(el("span", `season-indicator status-${label.toLowerCase().replace(/[^a-z]+/g, "-")}`), el("span", "", titleCase(label)));
    legend.append(item);
  }
  return legend;
}

function heading(title) {
  const header = el("div", "section-heading");
  const text = el("div");
  text.append(el("h2", "", title));
  header.append(text);
  view.append(header);
  return header;
}

function selectControl(label, options, value, onChange) {
  const wrapper = el("label", "control");
  const select = el("select");
  for (const [key, text] of options) {
    const option = el("option", "", titleCase(formatSeason(text)));
    option.value = key;
    select.append(option);
  }
  select.value = value;
  select.addEventListener("change", () => onChange(select.value));
  wrapper.append(el("span", "", titleCase(label)), select);
  return wrapper;
}

function sourceForRow(row, table) {
  const currentStatus = playerStatus(row, table);
  return academyPlayer(row, table) ? "Youth academy" : currentStatus === "Active" ? "Active squad" : currentStatus;
}

function playerSources(selected) {
  const sources = el("fieldset", "player-sources");
  sources.append(el("legend", "", "Player Source"));
  for (const source of ["Active squad", "On loan", "Departed", "Youth academy"]) {
    const label = el("label");
    const checkbox = el("input");
    checkbox.type = "checkbox";
    checkbox.checked = selected.has(source);
    checkbox.addEventListener("change", () => {
      if (checkbox.checked) selected.add(source);
      else selected.delete(source);
      render();
    });
    label.append(checkbox, titleCase(source));
    sources.append(label);
  }
  return sources;
}

function renderTransfers() {
  const all = [...movementHistories].flatMap(([id, history]) => history.events.map(event => ({ ...event, id })))
    .sort((a, b) => b.date - a.date);
  const available = [...new Set([...seasons, ...all.map(event => movementSeason(event.date))])].sort().reverse();
  if (selectedTransferSeason !== "All" && !available.includes(selectedTransferSeason)) selectedTransferSeason = "All";
  const header = heading("Transfer History");
  header.append(selectControl("Season", [["All", "All seasons"], ...available.map(season => [season, season])], selectedTransferSeason, value => {
    selectedTransferSeason = value; render();
  }));
  const categories = [...new Set(all.map(event => movementCategory(event.transferType)))].filter(type => !transferTypes.includes(type)).sort();
  for (const type of categories) {
    if (!knownTransferTypes.has(type)) { knownTransferTypes.add(type); selectedTransferTypes.add(type); }
  }
  const filters = el("fieldset", "player-sources transfer-types");
  filters.append(el("legend", "", "Transfer Type"));
  for (const type of [...transferTypes, ...categories]) {
    const label = el("label");
    const checkbox = el("input");
    checkbox.type = "checkbox";
    checkbox.checked = selectedTransferTypes.has(type);
    checkbox.addEventListener("change", () => {
      if (checkbox.checked) selectedTransferTypes.add(type);
      else selectedTransferTypes.delete(type);
      render();
    });
    label.append(checkbox, titleCase(type));
    filters.append(label);
  }
  view.append(filters);
  const directions = el("fieldset", "player-sources movement-directions");
  directions.append(el("legend", "", "Movement"));
  for (const direction of ["Joined", "Departed"]) {
    const label = el("label");
    const checkbox = el("input");
    checkbox.type = "checkbox";
    checkbox.checked = selectedMovementDirections.has(direction);
    checkbox.addEventListener("change", () => {
      if (checkbox.checked) selectedMovementDirections.add(direction);
      else selectedMovementDirections.delete(direction);
      render();
    });
    label.append(checkbox, direction);
    directions.append(label);
  }
  view.append(directions);
  const seasonEvents = all.filter(event => selectedTransferSeason === "All" || movementSeason(event.date) === selectedTransferSeason);
  if (selectedTransferSeason !== "All") {
    const label = `${formatSeason(selectedTransferSeason)} net transfer gain/loss: `;
    if (["23/24", "24/25"].includes(selectedTransferSeason)) {
      view.append(el("div", "transfer-totals", `${label}N/A`));
    } else {
      const net = transferNet(seasonEvents);
      const amount = new Intl.NumberFormat(undefined, { style: "currency", currency: "EUR", maximumFractionDigits: 0 }).format(net.total);
      const text = `${label}${net.total > 0 ? "+" : ""}${amount}${net.unknown ? ` (partial; ${net.unknown} unknown ${net.unknown === 1 ? "fee" : "fees"})` : ""}`;
      view.append(el("div", `transfer-totals${net.total < 0 ? " transfer-loss" : net.total > 0 ? " transfer-gain" : ""}`, text));
    }
  }
  const events = seasonEvents.filter(event => selectedTransferTypes.has(movementCategory(event.transferType)) &&
    selectedMovementDirections.has(event.kind === "Returned from loan" ? "Joined" : event.kind));
  const invalidDates = [...movementHistories.values()].flatMap(history => history.issues).filter(issue => issue.startsWith("Invalid "));
  if (invalidDates.length) view.append(el("p", "movement-warning", `${invalidDates.length} movement dates are invalid and omitted from transfer history.`));
  const panel = el("section", "table-panel profile-movements");
  const scroller = el("div", "table-scroll");
  scroller.tabIndex = 0;
  scroller.setAttribute("role", "region");
  scroller.setAttribute("aria-label", "Transfer history. Scroll horizontally to see all columns.");
  const table = el("table");
  table.append(el("caption", "sr-only", "Transfer history"));
  const head = el("thead");
  const headingRow = el("tr");
  const columns = [["name", "Player"], ["status", "Status"], ["club", "Club"], ["transferType", "Transfer Type"],
    ["fee", "Fee"], ["date", "Date"], ["age", "Age"], ["yearsActive", "Years Active"]];
  for (const [key, label] of columns) {
    const th = el("th", key === "name" ? "name-column" : ""); th.scope = "col";
    th.setAttribute("aria-sort", key === transferSortKey ? transferSortDirection === "asc" ? "ascending" : "descending" : "none");
    const button = el("button", "", `${label} ${key === transferSortKey ? transferSortDirection === "asc" ? "↑" : "↓" : "↕"}`);
    button.addEventListener("click", () => {
      transferSortDirection = key === transferSortKey ? transferSortDirection === "asc" ? "desc" : "asc" :
        ["date", "fee", "yearsActive"].includes(key) ? "desc" : "asc";
      transferSortKey = key;
      render();
    });
    th.append(button); headingRow.append(th);
  }
  head.append(headingRow);
  const body = el("tbody");
  const rows = events.map(event => {
    const person = findPlayerRow(workbook.Players, event.id);
    const source = person ? workbook.Players : [workbook.Start, ...seasons.map(season => workbook[season])].find(table => findPlayerRow(table, event.id));
    const record = person || (source && findPlayerRow(source, event.id));
    const name = source ? cell(record, source, "Preferred Name").text || cell(record, source, "Name").text : `Player ${event.id}`;
    return { ...event, name, status: currentStatus(event.id) };
  });
  const sortValue = event => {
    if (transferSortKey === "fee") return transferFee(event.feeValue);
    if (transferSortKey === "age") {
      const age = event.age === "-" ? NaN : Number(event.age);
      return Number.isFinite(age) ? age : null;
    }
    if (transferSortKey === "yearsActive") return event.kind === "Departed" ? null : event.yearsActive;
    return event[transferSortKey];
  };
  const sorted = sortRows(rows.map(event => ({ event, sort: { value: sortValue(event) } })), "sort", transferSortDirection);
  for (const { event } of sorted) {
    const row = el("tr");
    const identity = el("td", "name-column");
    const player = playerIdentity(event.id, event.name);
    player.append(movementArrow(event));
    identity.append(player); row.append(identity);
    const status = el("td"); status.append(statusBadge(event.status)); row.append(status);
    for (const value of [event.club, movementType(event.transferType), event.fee, event.dateText, event.age,
      event.kind === "Departed" || event.yearsActive === null ? "-" : event.yearsActive.toFixed(1)]) row.append(el("td", "", value));
    body.append(row);
  }
  if (!events.length) {
    const row = el("tr"); const empty = el("td", "empty", "No movements match the selected filters.");
    empty.colSpan = columns.length; row.append(empty); body.append(row);
  }
  table.append(head, body); scroller.append(table); panel.append(scroller); view.append(panel);
}

function renderRoleIndex() {
  const tables = [workbook.Start, ...seasons.map(season => workbook[season])];
  const latest = tables.at(-1);
  const records = playerRows(latest).rows.map(row => ({ row, table: latest, source: sourceForRow(row, latest) }));
  const included = new Set(records.map(({ row, table }) => playerId(row, table)).filter(Boolean));
  for (const table of [...tables.slice(0, -1)].reverse().concat(workbook.Players)) {
    for (const row of playerRows(table).rows) {
      const id = playerId(row, table);
      if (id && !included.has(id)) { records.push({ row, table, source: "Departed" }); included.add(id); }
    }
  }
  const labels = [...new Set(tables.flatMap(table => table.columns.map(column => column.label))
    .filter(label => POSITION_ORDER.some(position => label.startsWith(`${position} `))))];
  const roles = labels.filter(label => label.startsWith(`${selectedRolePosition} `)).sort();
  if (!roles.includes(selectedRole)) selectedRole = roles[0] || "";
  const header = heading("Role Index");
  header.append(selectControl("Position", POSITION_ORDER.map(position => [position, position]), selectedRolePosition, value => {
    selectedRolePosition = value; selectedRole = ""; render();
  }), selectControl("Role", roles.map(role => [role, role.slice(selectedRolePosition.length + 1)]), selectedRole, value => {
    selectedRole = value; render();
  }));
  view.append(playerSources(selectedRoleSources));
  const columns = ["Cl #", "Name", "Status", "Selected Role", "Other Roles"].map((label, index) => ({ key: `r${index}`, label, type: index === 0 ? "number" : "string" }));
  const rows = records.filter(record => selectedRoleSources.has(record.source)).flatMap(({ row, table, source }) => {
    const id = playerId(row, table);
    const playerRoleList = id ? playerRoles(tables, id) : rolesForRecords([{ row, table }]);
    const match = playerRoleList.find(role => role.replace(/ \+{1,2}$/, "") === selectedRole);
    if (!match) return [];
    const name = cell(row, table, "Preferred Name").text || cell(row, table, "Name").text;
    const values = [id ? Number(id) : null, name, source === "Active squad" ? "Active" : source, match, playerRoleList.filter(role => role !== match).join(", ")];
    return [Object.fromEntries(values.map((value, index) => [columns[index].key, { value, text: value === null ? "" : String(value) }]))];
  });
  renderTable({ sheet: "Role_Index", columns, rows }, { caption: "Role index", defaultSort: "Name", defaultDirection: "asc", format: false });
}

function renderTable(table, { columns = table.columns, linkedNames = true, searchable = true, caption = "Spreadsheet data", format = true, defaultSort = null, defaultDirection = "desc", initialSort = null, toolsContent = null } = {}) {
  const container = el("section", "table-panel");
  if (table.sheet === "Player_Titles") container.classList.add("honours-table");
  if (table.sheet === "Team_Stats") container.classList.add("club-stats-table");
  const tools = el("div", "table-tools");
  if (toolsContent) tools.append(toolsContent);
  const formatCell = format ? createCellFormatter(table) : () => ({});
  let search;
  if (searchable) {
    search = el("input");
    search.type = "search";
    search.placeholder = "Search this table…";
    search.setAttribute("aria-label", "Search this table");
    search.value = query;
    tools.append(search);
  }
  const scroller = el("div", "table-scroll");
  scroller.tabIndex = 0;
  scroller.setAttribute("role", "region");
  scroller.setAttribute("aria-label", `${caption}. Scroll horizontally to see all columns.`);
  const grid = el("table");
  const title = el("caption", "sr-only", caption);
  const thead = el("thead");
  const head = el("tr");
  const tbody = el("tbody");
  const defaultColumn = columns.find(column => column.label === defaultSort);
  let sortedKey = defaultColumn?.key || null;
  let direction = defaultDirection;
  const headers = new Map();
  for (const column of columns) {
    const th = el("th", ["Name", "Preferred Name"].includes(column.label) ? "name-column" : "");
    const group = competitionGroup(column.label);
    const previousGroup = competitionGroup(columns[columns.indexOf(column) - 1]?.label);
    if (group && group !== previousGroup) th.classList.add("competition-start");
    th.scope = "col";
    th.setAttribute("aria-sort", "none");
    const button = el("button", "", `${columnTitle(column.label)} ↕`);
    button.title = titleCase(["Pl #", "Sq #"].includes(column.label) ? "Squad number" : HELP[column.label] || awardTitle(formatSeason(column.label)));
    button.addEventListener("click", () => {
      if (sortedKey === column.key) direction = direction === "asc" ? "desc" : "asc";
      else direction = table.sheet === "Pos1_Timeline" || /^(Cl #|Age|Age Now|AN)$/.test(column.label) || /^(Pos\d*|Join Pos)$/.test(column.label) ? "asc" :
        column.type === "number" ? "desc" : "asc";
      sortedKey = column.key;
      drawRows();
    });
    th.append(button);
    head.append(th);
    headers.set(column.key, { th, button, column });
  }
  function drawRows() {
    const needle = (search?.value || "").trim().toLocaleLowerCase();
    let rows = table.rows.filter(row => !needle || columns.some(column =>
      displayText(column.label, row[column.key].text).toLocaleLowerCase().includes(needle) || formatSeason(row[column.key].text).toLocaleLowerCase().includes(needle)));
    if (sortedKey) {
      const label = headers.get(sortedKey)?.column.label;
      if (/^(Age|Age Now|AN)$/.test(label)) {
        const playersById = new Map(workbook.Players.rows.map(person => [playerId(person, workbook.Players), person]));
        rows = sortRows(rows, sortedKey, direction, label).map(row => {
          const ownDob = spreadsheetDate(cell(row, table, "DOB").value);
          const id = playerId(row, table);
          const person = id ? playersById.get(id) : null;
          const dob = ownDob ?? spreadsheetDate(cell(person, workbook.Players, "DOB").value);
          return { row, dob: { value: dob } };
        });
        rows = sortRows(rows, "dob", direction === "asc" ? "desc" : "asc").map(entry => entry.row);
      } else rows = sortRows(rows, sortedKey, direction, table.sheet === "Pos1_Timeline" ? "Pos1" : label);
    }
    else if (initialSort) rows = initialSort(rows);
    for (const [key, { th, button, column }] of headers) {
      th.setAttribute("aria-sort", key === sortedKey ? direction === "asc" ? "ascending" : "descending" : "none");
      button.textContent = `${columnTitle(column.label)} ${key === sortedKey ? direction === "asc" ? "↑" : "↓" : "↕"}`;
      if (table.sheet === "Player_Titles") {
        const icon = titleIcon(column.label);
        if (icon) button.prepend(icon);
      }
    }
    tbody.replaceChildren();
    for (const row of rows) {
      const tr = el("tr");
      const id = recordId(row, table);
      const isClub = table.sheet === "Player_Titles" && !id &&
        cell(row, table, "Name").text.trim().toUpperCase() === "SALFORD CITY";
      if (isClub) tr.classList.add("club-honours");
      for (const column of columns) {
        const entry = row[column.key];
        const missing = isMissing(entry.value);
        const td = el("td", typeof entry.value === "number" ? "numeric" : "");
        const isName = ["Name", "Preferred Name"].includes(column.label);
        if (isName) td.classList.add("name-column");
        if (headers.get(column.key).th.classList.contains("competition-start")) td.classList.add("competition-start");
        const linkedId = isName ? id || (table.isLeaderboard ? playerNames.get(entry.text) : null) : null;
        if (column.label === "Status") td.append(statusBadge(entry.text));
        else if (entry.players) td.append(awardPlayers(entry));
        else if (isName && isClub) {
          const identity = el("span", "table-player");
          const badge = el("img", "mini-headshot club-badge");
          badge.src = "data/logo/salford.png";
          badge.alt = "Salford City";
          identity.append(badge, el("strong", "", entry.text));
          td.append(identity);
        }
        else if (isName && !missing) td.append(playerIdentity(linkedNames ? linkedId : null, entry.text));
        else if (!missing && ["SM", "WF"].includes(column.label)) td.append(stars(entry.value));
        else td.textContent = missing ? "—" : displayText(column.label, entry.text);
        if (column.label === "Yrs Active" && missing && movementHistories?.get(id)?.issues.length) {
          td.title = movementHistories.get(id).issues.join(" ");
        }
        Object.assign(td.style, entry.style || formatCell(column, entry.value));
        if (table.sheet === "Team_Stats" && competitionGroup(column.label) &&
            (String(entry.value).trim().toLowerCase() === "winner" || (column.label === "League" && entry.value === 1))) {
          const competition = column.label === "League" ? cell(row, table, "Division").text : column.label;
          const icon = titleIcon(competition);
          if (icon) {
            icon.alt = `${competition} Winner`;
            icon.removeAttribute("aria-hidden");
            td.replaceChildren(icon);
            td.title = `${competition}: Winner`;
          } else {
            td.title = `Trophy icon unavailable for ${competition}.`;
            console.error(`Trophy icon unavailable for ${competition}.`);
          }
        }
        const seasonStatus = row.__timelineStatuses?.[column.key];
        if (seasonStatus && !["Not at club", "Not played yet"].includes(seasonStatus)) {
          const indicator = el("span", `season-indicator status-${seasonStatus.toLowerCase().replace(/[^a-z]+/g, "-")}`);
          indicator.title = `${formatSeason(column.label)}: ${seasonStatus}`;
          indicator.setAttribute("aria-label", `${formatSeason(column.label)}: ${seasonStatus}`);
          td.append(indicator);
        }
        tr.append(td);
      }
      tbody.append(tr);
    }
    if (!rows.length) {
      const td = el("td", "empty", "No matching rows.");
      td.colSpan = columns.length;
      const tr = el("tr");
      tr.append(td);
      tbody.append(tr);
    }
  }
  search?.addEventListener("input", () => { query = search.value; drawRows(); });
  if (columns.some(column => column.group)) {
    const groups = el("tr", "column-groups");
    for (const column of columns) {
      const previous = groups.lastElementChild;
      const label = column.group || "";
      if (previous && previous.textContent === label) previous.colSpan += 1;
      else {
        const group = el("th", "", label);
        group.scope = "colgroup";
        group.colSpan = 1;
        groups.append(group);
      }
    }
    thead.append(groups);
  }
  thead.append(head);
  grid.append(title, thead, tbody);
  scroller.append(grid);
  if (searchable || toolsContent) container.append(tools);
  container.append(scroller);
  view.append(container);
  drawRows();
  return container;
}

function profileBio(record, source, person, name, portrait, target) {
  const bioFields = [
    "Cl #", "Yt #", "Yt#", "Full Name", "Nat", "DOB", "Age Now",
    "Foot", "Height (cm)", "Weight (kg)", "Body Type", "Gen", "Academy",
    "Birthplace", "Yrs Active",
  ];
  const bio = new Map();
  const addFields = (table, row, fields) => {
    if (!row) return;
    for (const label of fields) {
      const value = cell(row, table, label);
      if (!isMissing(value.value) && !bio.has(label)) bio.set(label, { label, value });
    }
  };
  addFields(source, record, bioFields);
  if (!bio.has("Age Now")) addFields(source, record, ["Age"]);

  const players = workbook.Players;
  const youthNumber = youthId(person || record, person ? players : source);
  if (youthNumber) {
    const youth = workbook.Youth;
    const youthRecord = youth.rows.find(row => youthId(row, youth) === youthNumber);
    addFields(youth, youthRecord, ["Academy", "Birthplace"]);
  }
  const history = movementHistories.get(playerId(record, source));
  bio.set("Yrs Active", { label: "Yrs Active", value: statusEntry(history?.totalYears === null || !history ? "-" : history.totalYears.toFixed(1)) });
  const dob = spreadsheetDate(cell(person || record, person ? players : source, "DOB").value);
  const currentDate = spreadsheetDate(history?.currentDate);
  if (dob !== null && currentDate !== null) {
    const birth = new Date(dob);
    const current = new Date(currentDate);
    const age = current.getUTCFullYear() - birth.getUTCFullYear() -
      (current.getUTCMonth() < birth.getUTCMonth() ||
        (current.getUTCMonth() === birth.getUTCMonth() && current.getUTCDate() < birth.getUTCDate()) ? 1 : 0);
    bio.set("Age", { label: "Age", value: statusEntry(String(age)) });
  }
  if (bio.has("Age Now")) {
    if (!bio.has("Age")) bio.set("Age", { label: "Age", value: bio.get("Age Now").value });
    bio.delete("Age Now");
  }
  bio.delete("Sq #");

  const section = el("section", "detail-section");
  const header = el("div", "bio-header");
  const identity = el("div", "bio-identity");
  const clubNumber = cell(record, source, "Cl #").text;
  if (clubNumber) identity.append(el("span", "bio-club-number", `#${clubNumber}`));
  identity.append(el("h2", "", name), statusBadge(person ? statusForPlayerTab(person, players) : playerStatus(record, source)));
  const nationality = cell(record, source, "Nat").text;
  if (nationality) {
    const flag = el("span", "bio-nationality", nationFlag(nationality));
    flag.title = nationName(nationality);
    flag.setAttribute("aria-label", nationName(nationality));
    const code = nationCode(nationality);
    if (code) {
      const image = el("img");
      image.alt = "";
      image.setAttribute("aria-hidden", "true");
      image.referrerPolicy = "no-referrer";
      image.addEventListener("load", () => flag.replaceChildren(image));
      image.addEventListener("error", () => { flag.title = `Flag image unavailable: ${nationName(nationality)}`; });
      image.src = `https://flagcdn.com/w40/${code.toLowerCase()}.png`;
    }
    header.append(flag);
  }
  header.append(portrait, identity);
  section.append(header);
  const list = el("dl", "details");
  for (const label of ["Full Name", "Age", "DOB", "Birthplace", "Height (cm)", "Weight (kg)", "Body Type", "Foot", "Yrs Active", "Gen"]) {
    const value = bio.get(label)?.value || statusEntry("—");
    const item = el("div");
    const unit = label === "Height (cm)" ? "cm" : label === "Weight (kg)" ? "kg" : "";
    let display = unit && !new RegExp(`\\s${unit}$`, "i").test(value.text) ? `${value.text} ${unit}` : value.text;
    if (label === "Gen") display = ({ Y: "Yes", N: "No" })[value.text.toUpperCase()] || value.text;
    if (label === "Foot") display = ({ R: "Right", L: "Left" })[value.text.toUpperCase()] || value.text;
    const title = ({ Gen: "Generated", "Height (cm)": "Height", "Weight (kg)": "Weight" })[label] || HELP[label] || label;
    item.append(el("dt", "", titleCase(title)), el("dd", "", display));
    list.append(item);
  }
  section.append(list);
  target.append(section);
}

function profileStats(record, table, target, career = false) {
  if (!record) {
    target.append(el("p", "empty", "No statistics recorded."));
    return;
  }
  const formatter = createCellFormatter(table);
  const labels = { MR: "Average Match Rating", "Inj Wks": "Weeks Injured", CV: "Change in Value", CW: "Change in Wage", Gr: "Growth" };
  const groups = career ? [["Career Stats", ["AP", "GL", "AS", "CS", "MR", "GL/G", "AS/G", "CS%"]]] : [
    ["Attributes", ["Positions", "Age at Season End", "SM", "WF", "Ovr", "Pot", "Gr"]],
    [formatSeason(table.sheet), ["AP", "GL", "AS", "CS", "MR", "GL/G", "AS/G", "CS%", "Inj Wks"]],
    ["Value", ["Val", "Wage", "CV", "CW"]],
  ];
  for (const [title, fields] of groups) {
    const section = el("section", "detail-section");
    section.append(el("h3", "", title));
    const list = el("dl", "details profile-stats");
    if (title === "Attributes") list.classList.add("profile-attributes");
    for (const label of fields) {
      const positions = label === "Positions" ? [...new Set([1, 2, 3, 4].map(i => cell(record, table, `Pos${i}`).text).filter(value => !isMissing(value)))] : [];
      const value = label === "Positions" ? { value: positions.join("/"), text: positions.join("/") } : cell(record, table, label);
      if (isMissing(value.value)) continue;
      const item = el("div");
      const detail = el("dd");
      if (["SM", "WF"].includes(label)) detail.append(stars(value.value));
      else detail.textContent = value.text;
      item.append(el("dt", "", titleCase(labels[label] || HELP[label] || label)), detail);
      if (recordMetrics.includes(label) && typeof value.value === "number" && Number.isFinite(value.value)) {
        const badge = career ? value.value === careerHighs.get(label) ? "Career Record" : null :
          value.value === singleSeasonHighs.get(label) ? "Single-Season Record" :
            value.value === seasonHighs.get(table.sheet)?.get(label) ? "Season High" : null;
        if (badge) item.append(el("span", "record-badge", badge));
      }
      const column = table.columns.find(column => column.label === label);
      if (column && ["Ovr", "Pot", "Gr", "MR", "CV", "CW"].includes(label)) Object.assign(item.style, formatter(column, value.value));
      list.append(item);
    }
    if (list.childElementCount) { section.append(list); target.append(section); }
  }
}

function profileSnapshot(id, target) {
  const snapshot = playerSnapshots.players[id];
  if (!snapshot) return;
  const latest = workbook[seasons.at(-1)];
  const currentPosition = cell(findPlayerRow(latest, id), latest, "Pos1").text.trim();
  const currentGroup = positionalRatingGroup(currentPosition);
  const section = el("section", "detail-section player-snapshot");
  section.append(el("h3", "", `Attributes (${formatSeason(playerSnapshots.season)})`));
  const source = el("p", "snapshot-source");
  const link = el("a", "", "SoFIFA squad");
  link.href = playerSnapshots.source;
  link.target = "_blank";
  link.rel = "noreferrer";
  source.append("Source: ", link);
  section.append(source);
  const addRatings = (title, labels, values, activeGroup = null) => {
    section.append(el("h4", "snapshot-heading", title));
    const list = el("dl", "details snapshot-ratings");
    labels.forEach((label, index) => {
      const item = el("div");
      Object.assign(item.style, ratingStyle(values[index]));
      const term = el("dt", "", label);
      if (label === activeGroup) {
        const indicator = el("span", "current-position-indicator", "★");
        indicator.setAttribute("role", "img");
        indicator.setAttribute("aria-label", `Current primary position: ${currentPosition}`);
        indicator.title = `Current primary position: ${currentPosition}`;
        term.append(" ", indicator);
      }
      item.append(term, el("dd", "", String(values[index])));
      list.append(item);
    });
    section.append(list);
  };
  addRatings("Attribute Summary", snapshot.goalkeeper ? ["DIV", "HAN", "KIC", "REF", "SPD", "POS"] :
    ["PAC", "SHO", "PAS", "DRI", "DEF", "PHY"], snapshot.stats);
  if (!snapshot.goalkeeper) {
    addRatings("Positional Ratings", ["FB", "CB", "DM", "CM", "WM", "AM", "ST", "WG"], snapshot.positions, currentGroup);
  }
  target.append(section);
}

function profileRoles(id, target, period) {
  const end = period === "Total" ? seasons.length : seasons.indexOf(period) + 1;
  const roles = playerRoles([workbook.Start, ...seasons.slice(0, end).map(season => workbook[season])], id);
  const section = el("section", "detail-section profile-roles");
  section.append(el("h3", "", "Roles"));
  if (roles.length) {
    const list = el("ul", "profile-roles-list");
    roles.forEach(role => list.append(el("li", "", role)));
    section.append(list);
  } else section.append(el("p", "profile-note", "No roles recorded."));
  target.append(section);
}

function profileMovements(id, target, season = null) {
  const section = el("section", "detail-section profile-movements");
  section.append(el("h3", "", "Movements"));
  const history = movementHistories.get(id);
  const startYear = season ? 2000 + Number(season.slice(0, 2)) : null;
  const events = (history?.events || []).filter(event => startYear === null ||
    (event.date >= Date.UTC(startYear, 6, 1) && event.date < Date.UTC(startYear + 1, 6, 1)))
    .sort((a, b) => b.date - a.date);
  if (!history || history.issues.length) {
    section.append(el("p", "profile-note movement-warning", `Years active unavailable: ${history ? history.issues.join(" ") : "No movement records found."}`));
  }
  if (events.length) {
    const scroller = el("div", "table-scroll");
    scroller.tabIndex = 0;
    scroller.setAttribute("role", "region");
    scroller.setAttribute("aria-label", "Player movements. Scroll horizontally to see all columns.");
    const table = el("table");
    table.append(el("caption", "sr-only", "Player movements"));
    const head = el("thead");
    const headings = el("tr");
    for (const label of ["Club", "Transfer Type", "Fee", "Date", "Age", "Years Active"]) {
      const th = el("th", "", label);
      th.scope = "col";
      headings.append(th);
    }
    head.append(headings);
    const body = el("tbody");
    for (const event of events) {
      const row = el("tr");
      const club = el("td", "", event.club);
      club.append(movementArrow(event));
      row.append(club);
      for (const value of [movementType(event.transferType), event.fee, event.dateText, event.age,
        event.kind === "Departed" || event.yearsActive === null ? "-" : event.yearsActive.toFixed(1)]) {
        row.append(el("td", "", value));
      }
      body.append(row);
    }
    table.append(head, body);
    scroller.append(table);
    section.append(scroller);
  } else section.append(el("p", "profile-note", season ? "No movements recorded this season." : "No movements recorded."));
  target.append(section);
}

function profileHonours(id, target = view, season = null) {
  const selections = seasonLineups(workbook.TotS, workbook).filter(lineup =>
    lineup.players.some(player => player.id === id));
  if (season) {
    const selected = selections.some(lineup => lineup.season === season);
    const section = el("section", "detail-section honours-section");
    section.append(el("h3", "", "Honours"));
    const list = el("dl", "season-selection");
    const item = el("div");
    item.append(el("dt", "", "Team of the Season"), el("dd", "", selected ? "Yes" : "No"));
    list.append(item);
    section.append(list);
    const titles = seasonTitles(workbook.Titles_Timeline, id, season);
    if (titles.length) {
      const titleList = el("ul", "season-titles");
      for (const title of titles) {
        const item = el("li");
        const icon = titleIcon(title);
        if (icon) item.append(icon);
        item.append(el("span", "", title));
        titleList.append(item);
      }
      section.append(titleList);
    } else section.append(el("p", "profile-note", "No titles won this season."));
    target.append(section);
    return;
  }
  const honours = workbook.Player_Titles;
  const record = honours.rows.find(row => recordId(row, honours) === id);
  const rows = [{ honour: { value: "Titles", text: "Titles" }, count: { value: 0, text: "0" } }];
  if (record) {
    for (const label of ["TotS", "Titles", "Premier League", "Championship", "League One", "League Two", "Champions League", "Europa League", "Conference League", "FA Cup", "League Cup", "League Trophy", "Super Cup", "Community Shield"]) {
      const value = cell(record, honours, label);
      if (typeof value.value === "number" && (value.value > 0 || ["TotS", "Titles"].includes(label))) {
        const entry = { honour: { value: label, text: label }, count: { value: value.value, text: label === "Titles" && value.value === 0 ? "0" : value.text } };
        if (label === "Titles") rows[0] = entry;
        else rows.push(entry);
      }
    }
  }
  const section = el("section", "detail-section honours-section");
  section.append(el("h3", "", "Honours"));
  if (!rows.length) {
    section.append(el("p", "empty", "No honours recorded."));
    target.append(section);
    return;
  }
  const list = el("dl", "details profile-honours");
  const totals = ["Titles", "TotS"].flatMap(label => rows.filter(row => row.honour.text === label));
  const competitionRows = rows.filter(row => !["TotS", "Titles"].includes(row.honour.text));
  if (totals.length) {
    const totalList = el("dl", "profile-honour-totals");
    for (const row of totals) {
      const item = el("div");
      const detail = el("dd");
      detail.append(el("span", "honour-count", row.count.text));
      if (row.honour.text === "TotS" && (selections.length || row.count.value > 0)) {
        if (selections.length > 1) item.classList.add("multi-season");
        detail.append(el("span", "tots-seasons", selections.length
          ? selections.map(lineup => formatSeason(lineup.season)).join(", ")
          : "Selection seasons not recorded."));
      }
      item.append(el("dt", "", row.honour.text === "Titles" ? "Total Titles" : "Team of the Season Selections"), detail);
      totalList.append(item);
    }
    section.append(totalList);
  }
  for (const row of competitionRows) {
    const item = el("div");
    const name = el("dt");
    const icon = titleIcon(row.honour.text);
    if (icon) name.append(icon);
    name.append(el("span", "", row.honour.text));
    const detail = el("dd");
    detail.append(el("span", "honour-count", row.count.text));
    const wonSeasons = titleSeasons(workbook.Titles_Timeline, id, row.honour.text);
    if (wonSeasons.length > 1) item.classList.add("multi-season");
    const seasonList = el("span", "honour-seasons", wonSeasons.length ? wonSeasons.map(formatSeason).join(", ") : "Winning seasons not recorded.");
    detail.append(seasonList);
    item.append(name, detail);
    list.append(item);
  }
  section.append(list);
  target.append(section);
}

function profileChart(seasonRecords, target) {
  const metrics = { AP: "Appearances", GL: "Goals", AS: "Assists", CS: "Clean sheets", "GL/G": "Goals per game", "AS/G": "Assists per game", "CS%": "Clean sheet percentage", MR: "Average match rating", Ovr: "Overall rating", Pot: "Potential", Val: "Market value", Wage: "Wage" };
  const section = el("section", "detail-section profile-chart");
  const header = el("div", "profile-section-heading");
  header.append(el("h3", "", "Stats Timeline"), selectControl("Statistic", Object.entries(metrics), selectedProfileMetric, value => {
    selectedProfileMetric = value;
    section.replaceWith(profileChart(seasonRecords, target));
  }));
  section.append(header);
  const points = seasons.map(season => {
    const entry = seasonRecords.find(record => record.season === season);
    return { season: formatSeason(season), ...(entry ? cell(entry.row, entry.table, selectedProfileMetric) : { value: null, text: "" }) };
  });
  const averages = profileComparison(workbook, seasons, seasonRecords, selectedProfileMetric);
  const values = [...points, ...averages].filter(point => typeof point.value === "number" && Number.isFinite(point.value));
  if (!values.length) {
    section.append(el("p", "empty", "No seasonal values recorded for this statistic."));
  } else {
    const svgNode = (tag, attributes, text) => {
      const node = document.createElementNS("http://www.w3.org/2000/svg", tag);
      for (const [key, value] of Object.entries(attributes)) node.setAttribute(key, value);
      if (text !== undefined) node.textContent = text;
      return node;
    };
    const svg = svgNode("svg", { viewBox: "0 0 640 260", role: "img", "aria-label": `${metrics[selectedProfileMetric]} by season` });
    svg.append(svgNode("title", {}, `${metrics[selectedProfileMetric]} by season`));
    const { minimum, maximum, ticks, integer: wholeNumbers } = profileChartScale(selectedProfileMetric, values.map(point => point.value));
    const x = index => points.length === 1 ? 340 : 66 + index * 540 / (points.length - 1);
    const y = value => 206 - (value - minimum) * 176 / (maximum - minimum);
    const number = value => selectedProfileMetric === "MR" ? value.toFixed(1) :
      selectedProfileMetric === "CS%" ? `${Math.round(value * 100)}%` :
        new Intl.NumberFormat(undefined, { notation: wholeNumbers ? "standard" : "compact", maximumFractionDigits: wholeNumbers ? 0 : 2 }).format(value);
    const averageNumber = value => selectedProfileMetric === "CS%" ? `${new Intl.NumberFormat(undefined, { maximumFractionDigits: 2 }).format(value * 100)}%` :
      new Intl.NumberFormat(undefined, { notation: ["Val", "Wage"].includes(selectedProfileMetric) ? "compact" : "standard", maximumFractionDigits: 2 }).format(value);
    for (const value of ticks) {
      svg.append(svgNode("line", { x1: 66, x2: 606, y1: y(value), y2: y(value), class: "chart-grid" }),
        svgNode("text", { x: 57, y: y(value) + 4, "text-anchor": "end", class: "chart-y-label" }, number(value)));
    }
    svg.append(svgNode("rect", { x: 66, y: 30, width: 540, height: 176, class: "chart-border" }));
    let previousAverage = null;
    averages.forEach((point, index) => {
      if (point.value === null) { previousAverage = null; return; }
      if (previousAverage) svg.append(svgNode("line", { x1: previousAverage.x, y1: previousAverage.y, x2: x(index), y2: y(point.value), class: "chart-average-line" }));
      const description = `${formatSeason(point.season)} ${point.group} average: ${averageNumber(point.value)} (${point.count} players)`;
      const dot = svgNode("circle", { cx: x(index), cy: y(point.value), r: 4, tabindex: "0", class: "chart-average-dot", "aria-label": description });
      dot.append(svgNode("title", {}, description));
      svg.append(dot);
      previousAverage = { x: x(index), y: y(point.value) };
    });
    let previous = null;
    points.forEach((point, index) => {
      const valid = typeof point.value === "number" && Number.isFinite(point.value);
      if (index % Math.max(1, Math.ceil(points.length / 8)) === 0 || index === points.length - 1) {
        svg.append(svgNode("text", { x: x(index), y: 239, "text-anchor": "middle" }, point.season));
      }
      if (!valid) { previous = null; return; }
      if (previous) svg.append(svgNode("line", { x1: previous.x, y1: previous.y, x2: x(index), y2: y(point.value), class: "chart-line" }));
      const dot = svgNode("circle", { cx: x(index), cy: y(point.value), r: 4, tabindex: "0", class: "chart-dot", "aria-label": `${point.season}: ${point.text}` });
      dot.append(svgNode("title", {}, `${point.season}: ${point.text}`));
      svg.append(dot);
      previous = { x: x(index), y: y(point.value) };
    });
    section.append(svg);
    const legend = el("div", "chart-legend");
    for (const [label, dotClass] of [["Player", "chart-legend-player"], ["Position average", "chart-legend-average"]]) {
      const item = el("div");
      const dot = el("span", `chart-legend-dot ${dotClass}`);
      dot.setAttribute("aria-hidden", "true");
      item.append(dot, el("span", "", label));
      legend.append(item);
    }
    section.append(legend);
    const list = el("dl", "chart-values");
    points.forEach((point, index) => {
      const item = el("div");
      const average = averages[index];
      const averageText = average.value === null ? "—" : averageNumber(average.value);
      const value = el("dd");
      value.append(el("span", "chart-player-value", isMissing(point.value) ? "—" : point.text),
        document.createTextNode(" "), el("span", "chart-average-value", `(${averageText})`));
      item.append(el("dt", "", point.season), value);
      list.append(item);
    });
    section.append(list);
  }
  target.append(section);
  return section;
}

function profile(id) {
  const players = workbook.Players;
  const person = players.rows.find(row => recordId(row, players) === id);
  let source = players;
  let record = person;
  if (!record) {
    for (const table of [workbook.Start, ...[...seasons].reverse().map(season => workbook[season])]) {
      record = table.rows.find(row => playerId(row, table) !== null && recordId(row, table) === id);
      if (record) { source = table; break; }
    }
  }
  if (!record || !id || !/^\d+$/.test(id)) {
    heading("Player not found");
    view.append(Object.assign(el("a", "", "Back to players"), { href: "#players" }));
    return;
  }
  const name = cell(record, source, "Preferred Name").text || cell(record, source, "Name").text;
  const back = el("a", "back-link", "← Back to players");
  back.href = "#players";
  const toolbar = el("div", "profile-toolbar");
  toolbar.append(back);
  view.append(toolbar);
  const portrait = el("div", "portrait");
  portrait.append(playerPhoto(id, name, "profile-photo"));

  const layout = el("div", "profile-layout");
  const bioColumn = el("aside", "profile-bio");
  const statsColumn = el("div", "profile-main");
  layout.append(bioColumn, statsColumn);
  view.append(layout);
  profileBio(record, source, person, name, portrait, bioColumn);
  const career = workbook.Players_Stats;
  const careerRecord = career.rows.find(row => recordId(row, career) === id);
  const seasonRecords = seasons.map(season => {
    const table = workbook[season];
    const row = findPlayerRow(table, id);
    return row ? { season, table, row } : null;
  }).filter(Boolean);
  const periods = [["Total", "Career"], ...[...seasonRecords].reverse().map(entry => [entry.season, entry.season])];
  if (!periods.some(([value]) => value === selectedProfilePeriod)) selectedProfilePeriod = "Total";
  toolbar.append(selectControl("Period", periods, selectedProfilePeriod, value => {
    selectedProfilePeriod = value;
    render();
  }));
  if (selectedProfilePeriod === "Total") {
    profileStats(careerRecord, career, statsColumn, true);
  } else {
    const selected = seasonRecords.find(entry => entry.season === selectedProfilePeriod);
    if (selected) {
      profileStats(selected.row, selected.table, statsColumn);
    }
  }
  profileHonours(id, bioColumn, selectedProfilePeriod === "Total" ? null : selectedProfilePeriod);
  if (selectedProfilePeriod === "Total") {
    profileChart(seasonRecords, statsColumn);
    profileRoles(id, statsColumn, selectedProfilePeriod);
    profileSnapshot(id, statsColumn);
  } else profileRoles(id, statsColumn, selectedProfilePeriod);
  profileMovements(id, statsColumn, selectedProfilePeriod === "Total" ? null : selectedProfilePeriod);
}

function renderTeamOfSeason() {
  const currentDate = spreadsheetDate(cell(workbook.Settings.rows[0], workbook.Settings, "Current date").value);
  const lineups = seasonLineups(workbook.TotS, workbook).filter(lineup => !isFutureSeason(lineup.season, currentDate));
  const header = heading("Season Awards");
  if (!lineups.length) {
    view.append(el("p", "empty", "No Team of the Season records found."));
    return;
  }
  if (selectedTotsSeason !== "Timeline" && !lineups.some(lineup => lineup.season === selectedTotsSeason)) {
    selectedTotsSeason = [...lineups].reverse().find(lineup => lineup.players.some(player => !isMissing(player.name)))?.season || lineups[0].season;
  }
  header.append(selectControl("View", [["Timeline", "Timeline"], ...[...lineups].reverse().map(lineup => [lineup.season, lineup.season])], selectedTotsSeason, value => { selectedTotsSeason = value; render(); }));
  const awards = workbook.Season_Awards.awards;
  if (selectedTotsSeason === "Timeline") {
    const table = workbook.Season_Awards;
    const columns = [table.columns[0],
      ...awards.columns.slice(1).map(column => ({ ...column, key: `award-${column.key}`, group: "Season Awards" })),
      ...table.columns.slice(1).map(column => ({ ...column, group: "Team of the Season" }))];
    const rows = table.rows.filter(row => !isFutureSeason(cell(row, table, "Season").value, currentDate)).map(row => {
      const season = cell(row, table, "Season").value;
      const awardRow = awards.rows.find(entry => cell(entry, awards, "Season").value === season);
      return { ...row, ...Object.fromEntries(awards.columns.slice(1).map(column =>
        [`award-${column.key}`, awardRow?.[column.key] || statusEntry("")])) };
    });
    const panel = renderTable({ ...table, columns, rows }, { caption: "Season Awards Timeline", searchable: true });
    panel.classList.add("awards-timeline");
    return;
  }
  const lineup = lineups.find(entry => entry.season === selectedTotsSeason);
  const panel = el("section", "formation-panel");
  panel.append(el("h3", "formation-title", formatSeason(lineup.season)));
  if (lineup.players.every(player => isMissing(player.name))) panel.append(el("p", "lineup-empty", `No Team of the Season recorded for ${formatSeason(lineup.season)} yet.`));
  const pitch = el("div", "pitch");
  pitch.setAttribute("role", "group");
  pitch.setAttribute("aria-label", `${formatSeason(lineup.season)} Team of the Season, 4-2-3-1 wide formation`);
  pitch.append(el("div", "pitch-lines"), el("div", "centre-circle"), el("div", "penalty-area top"), el("div", "penalty-area bottom"));
  for (const player of lineup.players) {
    const slot = el("div", "formation-player");
    slot.style.left = `${player.x}%`;
    slot.style.top = `${player.y}%`;
    slot.dataset.position = player.position;
    const shirt = el("span", "shirt", player.number || "—");
    shirt.setAttribute("aria-hidden", "true");
    const card = el("div", "formation-name");
    const name = isMissing(player.name) ? "Not selected" : player.name;
    card.append(el("span", "sr-only", `${player.position}, number ${player.number || "unknown"}: `));
    const id = player.id;
    card.append(id ? playerLink(id, name) : el("span", "", name));
    if (!isMissing(player.name)) card.prepend(playerPhoto(id, name, "tots-player-photo"));
    slot.append(el("span", "formation-position", player.position), shirt, card);
    pitch.append(slot);
  }
  panel.append(pitch);
  const layout = el("div", "season-awards-layout");
  const other = el("aside", "season-awards-other");
  const awardRow = awards.rows.find(row => cell(row, awards, "Season").value === selectedTotsSeason);
  for (const column of awards.columns.slice(1)) {
    const box = el("section", "detail-section award-card");
    box.append(el("h3", "", `${awardTitle(column.label)}:`), awardPlayers(awardRow?.[column.key]));
    other.append(box);
  }
  layout.append(panel, other);
  view.append(layout);
}

function renderPlayerStats(table) {
  const section = heading("Player Stats");
  section.classList.add("player-stats-heading");
  const layout = el("div", "player-stats-layout");
  const stats = el("div", "career-table");
  const leaderboard = el("aside", "stats-leaderboard");
  leaderboard.append(el("h2", "mobile-leaderboard-title", "Stats Leaderboard"));
  layout.append(stats, leaderboard);
  view.append(layout);
  const statsPanel = renderTable(table, { caption: "Player Stats", defaultSort: "Cl #", defaultDirection: "asc" });
  stats.append(statsPanel);
  const header = el("div", "leaderboard-heading");
  section.append(el("h2", "leaderboard-title", "Stats Leaderboard"));
  header.append(selectControl("Statistic", LEADERBOARD_METRICS.map(key => [key, HELP[key]]), leaderboardMetric, value => {
    leaderboardMetric = value;
    render();
  }));
  const rankings = table.leaderboards?.[leaderboardMetric];
  if (!rankings) {
    leaderboard.append(el("p", "movement-warning", "This statistic's leaderboard is missing from Players_Stats."));
    return;
  }
  leaderboard.append(renderTable(rankings, { caption: `${titleCase(HELP[leaderboardMetric])} Leaderboard`, searchable: false, toolsContent: header }));
}

function render() {
  if (!workbook) return;
  view.replaceChildren();
  const [page, id] = location.hash.slice(1).split("/");
  const route = page === "sandbox" ? "builder" : page || "squad";
  sandboxFrame = null;
  sandboxRoster = null;
  document.querySelectorAll("[data-nav]").forEach(link => {
    if (link.dataset.nav === (route === "player" ? "players" : route)) link.setAttribute("aria-current", "page");
    else link.removeAttribute("aria-current");
  });
  if (route === "player") {
    profile(decodeURIComponent(id || ""));
    return;
  }
  if (route === "squad") {
    const header = heading("Squad");
    header.append(selectControl("Season", [...seasons].reverse().map(season => [season, season]).concat([["Start", "Start"]]), selectedSeason, value => { selectedSeason = value; render(); }));
    const roster = playerRows(workbook[selectedSeason]);
    const rows = roster.rows.filter(row => selectedSquadSources.has(sourceForRow(row, roster)));
    const table = withStatus({ ...roster, rows }, row => playerStatus(row, roster));
    view.append(playerSources(selectedSquadSources));
    const compact = ["Pl #", "Sq #", "Name", "Nat", "Age", "AN", "Pos1", "Pos2", "Pos3", "Pos4", "Ovr", "Pot", "Gr", "SM", "WF", "AP", "GL", "AS", "CS", "MR", "GL/G", "AS/G", "CS%", "Cnt YR", "Val", "Value", "CV", "Wage", "CW", "Inj Wks", "Status"];
    const initialSquadSort = rows => sortSquadRows(rows, roster, row => playerStatus(row, roster));
    const squadColumns = table.columns.filter(column => compact.includes(column.label) && (column.label !== "AN" || !table.columns.some(entry => entry.label === "Age")))
      .map(column => column.label === "AN" ? { ...column, label: "Age" } : column);
    renderTable(table, { columns: squadColumns, caption: `Squad ${formatSeason(selectedSeason)}`, initialSort: initialSquadSort });
  } else if (route === "transfers") {
    renderTransfers();
  } else if (route === "roles") {
    renderRoleIndex();
  } else if (route === "builder") {
    heading("Squad Builder");
    const latestSeason = seasons.at(-1);
    try {
      const table = playerRows(workbook[latestSeason]);
      const players = clubPlayersForSandbox(table,
        row => playerStatus(row, table),
        row => recordId(row, table),
        row => academyPlayer(row, table), workbook.Players);
      sandboxRoster = { type: "touchline-roster", season: latestSeason, players };
      sandboxFrame = el("iframe", "sandbox-frame");
      sandboxFrame.title = "Squad Builder";
      sandboxFrame.src = "sandbox/index.html?integrated=1";
      view.append(sandboxFrame);
    } catch (error) {
      view.append(el("p", "sandbox-error", `Squad Builder could not load the squad: ${error.message} Check the latest squad's player details and refresh data.`));
    }
  } else if (route === "timelines") {
    const header = heading("Timelines");
    header.append(selectControl("Timeline", Object.entries(TIMELINES), metric, value => { metric = value; render(); }));
    view.append(timelineLegend());
    const timeline = withStatus(withTimelineStatuses(playerRows(workbook[metric])), row => statusForPlayerTab(row, workbook[metric]));
    renderTable(timeline, {
      caption: `${TIMELINES[metric]} timeline`,
      defaultSort: "Cl #",
      defaultDirection: "asc",
    });
  } else if (route === "tots") {
    renderTeamOfSeason();
  } else {
    const pages = {
      players: ["Players", "Players"],
      career: ["Players_Stats", "Player Stats"],
      honours: ["Player_Titles", "Honours"],
      youth: ["Youth", "YA Graduates"],
      team: ["Team_Stats", "Club Stats"],
    };
    const config = pages[route];
    if (!config) { heading("Page not found"); return; }
    if (route !== "career") heading(config[1]);
    let table = ["players", "career"].includes(route) ? playerRows(workbook[config[0]]) : workbook[config[0]];
    if (route === "players") {
      table = withStatus(table, row => statusForPlayerTab(row, workbook.Players));
      const incomplete = [...movementHistories.values()].filter(history => history.issues.length).length;
      if (incomplete) view.append(el("p", "profile-note movement-warning", `Years active is unavailable for ${incomplete} players with incomplete movement records. Open a player profile for details.`));
    }
    if (route === "youth") {
      const youth = linkedYouthTable(table, workbook.Players);
      table = withStatus(youth, row => {
        const id = playerId(row, youth);
        return id ? currentStatus(id) : "Unknown";
      });
    }
    if (route === "career") {
      table = withStatus(table, row => statusForPlayerTab(row, workbook.Players_Stats));
      renderPlayerStats(table);
      return;
    }
    if (route === "honours") {
      const titles = table.columns.find(column => column.label === "Titles");
      if (titles) table = { ...table, rows: table.rows.map(row => isMissing(row[titles.key]?.value) || row[titles.key]?.value === 0
        ? { ...row, [titles.key]: { value: 0, text: "0" } } : row) };
      const groups = ["league", "continental", "cup", "one-off"];
      table = { ...table, columns: [...table.columns.filter(column => !competitionGroup(column.label)),
        ...groups.flatMap(group => table.columns.filter(column => competitionGroup(column.label) === group))] };
    }
    if (route === "team") table = { ...table, columns: table.columns.filter(column => [
      "Season", "Division", "League", "UCL", "UEL", "UECL", "FA Cup", "L. Cup", "League Cup", "L. Trophy", "League Trophy",
      "Super Cup", "C. Shield", "Community Shield", "P", "W", "D", "L", "F", "A", "GD", "W%", "Squad Value", "Transfer Profit",
    ].includes(column.label)) };
    renderTable(table, {
      caption: config[1],
      defaultSort: ["players", "youth"].includes(route) ? "Cl #" : route === "career" ? "Total" : route === "honours" ? "Titles" : null,
      defaultDirection: ["players", "youth"].includes(route) ? "asc" : "desc",
    });
  }
}

async function refreshData() {
  refresh.disabled = true;
  view.setAttribute("aria-busy", "true");
  errorBox.hidden = true;
  try {
    const result = await loadWorkbook(message => { status.textContent = message; });
    applySeasonEndAges(result.workbook, result.seasons);
    applyCurrentAges(result.workbook);
    const histories = buildMovementHistories(result.workbook, result.seasons);
    applyActiveYears(result.workbook, histories);
    workbook = result.workbook;
    seasons = result.seasons;
    careerHighs = statisticHighs(workbook.Players_Stats, recordMetrics);
    seasonHighs = new Map(seasons.map(season => [season, statisticHighs(workbook[season], recordMetrics)]));
    singleSeasonHighs = new Map(recordMetrics.map(label => {
      const highs = [...seasonHighs.values()].map(high => high.get(label)).filter(value => value !== null);
      return [label, highs.length ? Math.max(...highs) : null];
    }));
    movementHistories = histories;
    playerNames = new Map();
    const ambiguousNames = new Set();
    for (const row of workbook.Players.rows) {
      const id = playerId(row, workbook.Players);
      if (!id) continue;
      for (const label of ["Preferred Name", "Full Name"]) {
        const name = cell(row, workbook.Players, label).text;
        if (!name) continue;
        if (playerNames.has(name) && playerNames.get(name) !== id) ambiguousNames.add(name);
        playerNames.set(name, id);
      }
    }
    for (const name of ambiguousNames) playerNames.delete(name);
    if (!selectedSeason || ![...seasons, "Start"].includes(selectedSeason)) selectedSeason = seasons.at(-1);
    status.textContent = `Live sheet loaded · ${seasons.length} seasons · updated ${new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}`;
    render();
  } catch (error) {
    status.textContent = workbook ? "Refresh failed. Previously loaded data is still displayed." : "Spreadsheet could not be loaded.";
    errorBox.textContent = `${error.message} Check your connection and that the spreadsheet is shared with anyone with the link, then press Refresh data.`;
    errorBox.hidden = false;
  } finally {
    refresh.disabled = false;
    view.setAttribute("aria-busy", "false");
  }
}

window.addEventListener("hashchange", () => { query = ""; render(); window.scrollTo(0, 0); });
refresh.addEventListener("click", refreshData);
refreshData();
