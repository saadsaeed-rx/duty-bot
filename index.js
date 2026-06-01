// index.js
require("dotenv").config();
const fs = require("fs");
const {
  Client, GatewayIntentBits, REST, Routes, SlashCommandBuilder
} = require("discord.js");
const {
  getWeekSchedule, formatSchedule, formatToday,
  findNextDutyDate, getRawDutyForDateStr, dateOnly, dayOfWeekPKT,
  MEMBERS, DUTIES, DAYS
} = require("./schedule");

const STATE_FILE = "./state.json";

function nowPKT() {
  const now = new Date();
  const pktOffset = 5 * 60 * 60 * 1000;
  const utc = now.getTime() + (now.getTimezoneOffset() * 60 * 1000);
  return new Date(utc + pktOffset);
}

function loadState() {
  return JSON.parse(fs.readFileSync(STATE_FILE, "utf8"));
}
function saveState(state) {
  fs.writeFileSync(STATE_FILE, JSON.stringify(state, null, 2));
}

function cleanExpiredDebts(state) {
  const todayStr = dateOnly(nowPKT());
  if (!state.dutyDebts) return;
  const before = state.dutyDebts.length;
  state.dutyDebts = state.dutyDebts.filter(d => d.scheduledRepayDate >= todayStr);
  if (state.dutyDebts.length !== before) saveState(state);
}

// Get the date string for a specific DAYS[] index within the current PKT week
function getDateStrForDayIndex(dayIndex, nowPkt) {
  const dow = dayOfWeekPKT(nowPkt);
  const diffToMonday = dow === 0 ? -6 : 1 - dow;
  const pktOffset = 5 * 60 * 60 * 1000;
  const utc = nowPkt.getTime() + (nowPkt.getTimezoneOffset() * 60 * 1000);
  const pktMs = utc + pktOffset;
  const targetMs = pktMs + (diffToMonday + dayIndex) * 86400000;
  const d = new Date(targetMs);
  const y  = d.getUTCFullYear();
  const m  = String(d.getUTCMonth() + 1).padStart(2, "0");
  const dy = String(d.getUTCDate()).padStart(2, "0");
  return `${y}-${m}-${dy}`;
}

const commands = [
  new SlashCommandBuilder()
    .setName("schedule")
    .setDescription("Show this week's full duty schedule"),

  new SlashCommandBuilder()
    .setName("today")
    .setDescription("Show today's duties only"),

  new SlashCommandBuilder()
    .setName("absent")
    .setDescription("Mark someone absent and assign a substitute for a day")
    .addStringOption(o => o.setName("day").setDescription("Which day?").setRequired(true)
      .addChoices(
        { name: "Monday",    value: "Monday" },
        { name: "Tuesday",   value: "Tuesday" },
        { name: "Wednesday", value: "Wednesday" },
        { name: "Thursday",  value: "Thursday" },
        { name: "Friday",    value: "Friday" }
      ))
    .addStringOption(o => o.setName("absent").setDescription("Who is absent?").setRequired(true)
      .addChoices(...MEMBERS.map(m => ({ name: m, value: m }))))
    .addStringOption(o => o.setName("substitute").setDescription("Who will cover?").setRequired(true)
      .addChoices(...MEMBERS.map(m => ({ name: m, value: m })))),

  new SlashCommandBuilder()
    .setName("holiday")
    .setDescription("Mark a date as a holiday (YYYY-MM-DD)")
    .addStringOption(o => o.setName("date").setDescription("e.g. 2026-05-26").setRequired(true)),

  new SlashCommandBuilder()
    .setName("removeholiday")
    .setDescription("Remove a marked holiday")
    .addStringOption(o => o.setName("date").setDescription("Date in YYYY-MM-DD format").setRequired(true)),

  new SlashCommandBuilder()
    .setName("holidays")
    .setDescription("List all marked holidays"),

  new SlashCommandBuilder()
    .setName("debt")
    .setDescription("Show outstanding duty debts"),

  new SlashCommandBuilder()
    .setName("clearabsent")
    .setDescription("Clear all absence overrides for this week"),

  new SlashCommandBuilder()
    .setName("reset")
    .setDescription("Reset everything — clears all absences, holidays, and debts")
    .addStringOption(o =>
      o.setName("confirm")
       .setDescription("Type RESET to confirm — this cannot be undone")
       .setRequired(true)
    ),

].map(c => c.toJSON());

async function registerCommands() {
  const rest = new REST({ version: "10" }).setToken(process.env.TOKEN);
  await rest.put(
    Routes.applicationGuildCommands(process.env.CLIENT_ID, process.env.GUILD_ID),
    { body: commands }
  );
  console.log("✅ Slash commands registered.");
}

const client = new Client({ intents: [GatewayIntentBits.Guilds] });
client.once("ready", () => console.log(`✅ Logged in as ${client.user.tag}`));

client.on("interactionCreate", async interaction => {
  if (!interaction.isChatInputCommand()) return;

  const state = loadState();
  cleanExpiredDebts(state);
  const now = nowPKT();

  // ── /schedule ──────────────────────────────────────────────────────────────
  if (interaction.commandName === "schedule") {
    const schedule = getWeekSchedule(now, state.holidays || [], state.overrides || {}, state.dutyDebts || []);
    await interaction.reply(formatSchedule(schedule));
  }

  // ── /today ─────────────────────────────────────────────────────────────────
  else if (interaction.commandName === "today") {
    const dow      = dayOfWeekPKT(now);
    const dayNames = ["Sunday","Monday","Tuesday","Wednesday","Thursday","Friday","Saturday"];
    const dayName  = dayNames[dow];
    const todayOverrides = (state.overrides || {})[dayName] || {};
    await interaction.reply(formatToday(now, state.holidays || [], todayOverrides, state.dutyDebts || []));
  }

  // ── /absent ────────────────────────────────────────────────────────────────
  else if (interaction.commandName === "absent") {
    const day        = interaction.options.getString("day");
    const absent     = interaction.options.getString("absent");
    const substitute = interaction.options.getString("substitute");

    if (absent === substitute)
      return await interaction.reply("❌ Absent person and substitute can't be the same!");

    if (!state.overrides) state.overrides = {};
    if (!state.overrides[day]) state.overrides[day] = {};
    state.overrides[day][absent] = substitute;

    const dayIndex  = DAYS.indexOf(day);
    const dateStr   = getDateStrForDayIndex(dayIndex, now);
    const rawAssign = getRawDutyForDateStr(dateStr, state.holidays || []);

    if (!state.dutyDebts) state.dutyDebts = [];
    if (!state.debt)      state.debt      = {};
    if (!state.debt[absent]) state.debt[absent] = [];

    const dutiesCovered = [];

    for (const [duty, assignedMember] of Object.entries(rawAssign)) {
      if (assignedMember === absent) {
        dutiesCovered.push(duty);

        const nextDateStr = findNextDutyDate(substitute, duty, dateStr, state.holidays || []);

        if (nextDateStr) {
          state.dutyDebts.push({
            duty,
            creditor:            substitute,
            debtor:              absent,
            createdFor:          day,
            scheduledRepayDate:  nextDateStr,
            recorded:            dateOnly(now)
          });

          state.debt[absent].push({
            owedTo:   substitute,
            duty,
            day,
            repayOn:  nextDateStr,
            recorded: dateOnly(now)
          });
        }
      }
    }

    saveState(state);

    let msg = `✅ **${absent}** is absent on **${day}**.\n`;
    msg    += `**${substitute}** will cover their duties.\n\n`;

    if (dutiesCovered.length > 0) {
      msg += `📝 **Duty debts created:**\n`;
      for (const duty of dutiesCovered) {
        const entry = state.debt[absent].slice().reverse().find(e => e.duty === duty && e.day === day);
        msg += `• **${duty}**: ${absent} will cover for ${substitute} on **${entry?.repayOn ?? "next scheduled turn"}**\n`;
      }
      msg += `\nAfter that, the schedule returns to normal automatically.`;
    } else {
      msg += `ℹ️ ${absent} had no duties on ${day} in the raw schedule.`;
    }

    await interaction.reply(msg);
  }

  // ── /holiday ───────────────────────────────────────────────────────────────
  else if (interaction.commandName === "holiday") {
    const date = interaction.options.getString("date").trim();

    if (!/^\d{4}-\d{2}-\d{2}$/.test(date))
      return await interaction.reply("❌ Please use YYYY-MM-DD format, e.g. `2026-05-26`");

    // Parse as a plain calendar date — no timezone conversion
    const [y, m, d] = date.split("-").map(Number);
    const parsed = new Date(Date.UTC(y, m - 1, d));
    if (isNaN(parsed.getTime()))
      return await interaction.reply("❌ That doesn't look like a valid date.");

    const dayNames = ["Sunday","Monday","Tuesday","Wednesday","Thursday","Friday","Saturday"];
    const dow      = parsed.getUTCDay(); // safe: we built it from UTC components directly
    const dayLabel = dayNames[dow];

    if (!state.holidays) state.holidays = [];
    if (state.holidays.includes(date))
      return await interaction.reply(`ℹ️ ${date} (${dayLabel}) is already marked as a holiday.`);

    state.holidays.push(date);
    state.holidays.sort();
    saveState(state);

    await interaction.reply(
      `🏖️ **${date} (${dayLabel})** marked as a holiday.\n` +
      `The rotation will skip this day — all following days shift accordingly.`
    );
  }

  // ── /removeholiday ─────────────────────────────────────────────────────────
  else if (interaction.commandName === "removeholiday") {
    const date = interaction.options.getString("date").trim();
    if (!state.holidays || !state.holidays.includes(date))
      return await interaction.reply(`ℹ️ ${date} is not currently marked as a holiday.`);
    state.holidays = state.holidays.filter(h => h !== date);
    saveState(state);
    await interaction.reply(`✅ Holiday removed: **${date}**. Rotation adjusted.`);
  }

  // ── /holidays ──────────────────────────────────────────────────────────────
  else if (interaction.commandName === "holidays") {
    const list = state.holidays || [];
    if (list.length === 0) return await interaction.reply("📅 No holidays marked.");
    const dayNames = ["Sunday","Monday","Tuesday","Wednesday","Thursday","Friday","Saturday"];
    const lines = list.map(h => {
      const [y, m, d] = h.split("-").map(Number);
      const dow = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
      return `• ${h} (${dayNames[dow]})`;
    });
    await interaction.reply("**🏖️ Marked Holidays**\n\n" + lines.join("\n"));
  }

  // ── /debt ──────────────────────────────────────────────────────────────────
  else if (interaction.commandName === "debt") {
    const debts = state.dutyDebts || [];
    if (debts.length === 0)
      return await interaction.reply("✅ No outstanding duty debts!");
    let msg = "**📋 Outstanding Duty Debts**\n\n";
    for (const d of debts) {
      msg += `• **${d.debtor}** owes **${d.duty}** to **${d.creditor}** — auto-repay on **${d.scheduledRepayDate}** (from ${d.createdFor}, recorded ${d.recorded})\n`;
    }
    await interaction.reply(msg);
  }

  // ── /clearabsent ───────────────────────────────────────────────────────────
  else if (interaction.commandName === "clearabsent") {
    state.overrides = {};
    saveState(state);
    await interaction.reply("🗑️ All absence overrides cleared.");
  }

  // ── /reset ─────────────────────────────────────────────────────────────────
  else if (interaction.commandName === "reset") {
    const confirm = interaction.options.getString("confirm");
    if (confirm !== "RESET")
      return await interaction.reply("❌ Type exactly `RESET` in the confirm field. Nothing was changed.");

    saveState({ holidays: [], overrides: {}, debt: {}, dutyDebts: [] });
    await interaction.reply(
      "♻️ **State has been reset.**\n\n" +
      "• All holidays cleared\n" +
      "• All absence overrides cleared\n" +
      "• All duty debts cleared\n\n" +
      "The rotation continues from the anchor date as normal."
    );
  }
});
// Keep-alive server for Render free tier
const http = require("http");
http.createServer((req, res) => {
  res.writeHead(200);
  res.end("DutyBot is alive!");
}).listen(process.env.PORT || 3000, () => {
  console.log("✅ Keep-alive server running");
});

registerCommands().then(() => client.login(process.env.TOKEN));