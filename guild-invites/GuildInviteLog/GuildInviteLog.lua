-- Remembers who invited whom to your guild. The game keeps the last 100 guild events on the server, also the
-- ones from while you were offline, so this reads that log at login and every few minutes after.
-- The game writes GuildInviteLogDB to disk when you log out or type /reload.
-- One line per invite: "time|invited player|inviter". Time is in seconds, and about an hour precise.
local MAX_LINES = 5000
local HOUR, DAY = 3600, 86400

-- Forever names are "First Last". Some calls add "-Realm", which no player ever sees.
local function clean(name)
  if type(name) ~= "string" or name == "" or name == UNKNOWN then return nil end
  name = name:match("^(%S+ [^%-]+)%-") or name
  if name:find("[|\"\n]") then return nil end
  return name
end

local function readLog()
  GuildInviteLogDB = GuildInviteLogDB or {}
  local lines = GuildInviteLogDB.lines or {}
  GuildInviteLogDB.lines = lines
  -- The last known invite per pair. The log only says how long ago something was, so times shift a little.
  local known = {}
  for i, line in ipairs(lines) do
    local t, pair = line:match("^(%d+)|(.+)$")
    if pair then known[pair] = { i = i, t = tonumber(t) } end
  end
  local added = 0
  for i = 1, GetNumGuildEvents() do
    local kind, inviter, invited, _, years, months, days, hours = GetGuildEventInfo(i)
    local hidden = issecretvalue and (issecretvalue(kind) or issecretvalue(inviter) or issecretvalue(invited))
    if not hidden and kind == "invite" then
      inviter, invited = clean(inviter), clean(invited)
      if inviter and invited then
        local ago = ((years or 0) * 365 + (months or 0) * 30 + (days or 0)) * DAY + (hours or 0) * HOUR
        local t, pair = GetServerTime() - ago, invited .. "|" .. inviter
        local k = known[pair]
        if not k or t - k.t > 2 * DAY then
          lines[#lines + 1] = t .. "|" .. pair
          known[pair] = { i = #lines, t = t }
          added = added + 1
        end
      end
    end
  end
  while #lines > MAX_LINES do table.remove(lines, 1) end
  return added
end

local frame = CreateFrame("Frame")
frame:RegisterEvent("PLAYER_LOGIN")
frame:RegisterEvent("GUILD_EVENT_LOG_UPDATE")
frame:SetScript("OnEvent", function(_, event)
  if event == "GUILD_EVENT_LOG_UPDATE" then
    readLog()
    return
  end
  local function ask() if IsInGuild() then QueryGuildEventLog() end end
  C_Timer.After(10, ask)
  C_Timer.NewTicker(300, ask)
end)

SLASH_GUILDINVITELOG1 = "/invitelog"
SlashCmdList.GUILDINVITELOG = function()
  local lines = GuildInviteLogDB and GuildInviteLogDB.lines or {}
  print("Guild Invite Log: " .. #lines .. " invites saved. The last ones:")
  for i = math.max(1, #lines - 4), #lines do
    local t, invited, inviter = lines[i]:match("^(%d+)|(.-)|(.+)$")
    if t then print("  " .. date("%d %b", tonumber(t)) .. ": " .. inviter .. " invited " .. invited) end
  end
end
