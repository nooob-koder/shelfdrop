function escapeLuaString(str) {
  return String(str || '')
    .replace(/\\/g, '\\\\')
    .replace(/"/g, '\\"')
    .replace(/\r|\n/g, '');
}

/**
 * Generate a self-contained 1-file KOReader userpatch (koreader/patches/2-kindrop-autosync.lua)
 * that silently downloads queued KinDrop books & Morning Papers whenever Wi-Fi connects.
 */
export function buildKoreaderAutosyncLua({ baseUrl, opdsPasscode = '' }) {
  const opdsUrl = `${baseUrl.replace(/\/+$/, '')}/opds`;
  const authHeaderValue = opdsPasscode
    ? `Basic ${Buffer.from(`kindle:${opdsPasscode}`).toString('base64')}`
    : '';

  return `-- KinDrop Auto-Sync Userpatch for KOReader
-- Drop this file into your Kindle's koreader/patches/ folder once.
-- Whenever KOReader connects to Wi-Fi (or wakes up online), it checks KinDrop
-- and downloads queued books & your daily Morning Paper into /mnt/us/documents/Books/KinDrop/.

local DataStorage = require("datastorage")
local Event = require("ui/event")
local FileManager = require("apps/filemanager/filemanager")
local InfoMessage = require("ui/widget/infomessage")
local NetworkMgr = require("ui/network/manager")
local UIManager = require("ui/uimanager")
local http = require("socket.http")
local https = require("ssl.https")
local lfs = require("libs/libkoreader-lfs")
local ltn12 = require("ltn12")
local socketutil = require("socketutil")

local OPDS_URL = "${escapeLuaString(opdsUrl)}"
local AUTH_HEADER = "${escapeLuaString(authHeaderValue)}"
local SEEN_FILE = DataStorage:getSettingsDir() .. "/kindrop_seen.txt"
local MIN_INTERVAL_SEC = 90

local last_sync_ts = 0
local syncing = false

local function unescape_xml(s)
    if not s then return "" end
    return s
        :gsub("&amp;", "&")
        :gsub("&lt;", "<")
        :gsub("&gt;", ">")
        :gsub("&quot;", '"')
        :gsub("&apos;", "'")
end

local function sanitize_filename(name)
    local cleaned = (name or "book"):gsub('[\\\\/:*?"<>|]', ""):gsub("%s+", " "):gsub("^%s*(.-)%s*$", "%1")
    if cleaned == "" then cleaned = "book" end
    return cleaned:sub(1, 80)
end

local function load_seen()
    local seen = {}
    local f = io.open(SEEN_FILE, "r")
    if f then
        for line in f:lines() do
            local trimmed = line:match("^%s*(.-)%s*$")
            if trimmed and trimmed ~= "" then
                seen[trimmed] = true
            end
        end
        f:close()
    end
    return seen
end

local function append_seen(id)
    local f = io.open(SEEN_FILE, "a")
    if f then
        f:write(id .. "\\n")
        f:close()
    end
end

local function request_url(url, sink)
    local client = url:match("^https://") and https or http
    local headers = {
        ["User-Agent"] = "KOReader-KinDrop/1.0",
    }
    if AUTH_HEADER ~= "" then
        headers["Authorization"] = AUTH_HEADER
    end
    socketutil:set_timeout(15, 45)
    local ok, code = client.request({
        url = url,
        method = "GET",
        headers = headers,
        sink = sink,
        redirect = true,
    })
    socketutil:reset_timeout()
    return ok, code
end

local function get_target_dir()
    local dir = "/mnt/us/documents/Books/KinDrop"
    local accum = ""
    for part in dir:gmatch("[^/]+") do
        accum = accum .. "/" .. part
        if lfs.attributes(accum, "mode") ~= "directory" then
            lfs.mkdir(accum)
        end
    end
    return dir
end

local function sync_kindrop()
    if syncing then return end
    if not NetworkMgr:isOnline() then return end

    local now = os.time()
    if now - last_sync_ts < MIN_INTERVAL_SEC then return end

    syncing = true
    last_sync_ts = now

    local ok_err, err = pcall(function()
        local chunks = {}
        local _, code = request_url(OPDS_URL, ltn12.sink.table(chunks))
        if tonumber(code) ~= 200 then
            return
        end

        local xml = table.concat(chunks)
        local seen = load_seen()
        local dest_dir = get_target_dir()
        local downloaded = 0

        for entry in xml:gmatch("<entry>(.-)</entry>") do
            local id = unescape_xml(entry:match("<id>(.-)</id>") or "")
            local title = unescape_xml(entry:match("<title>(.-)</title>") or "KinDrop Book")
            local acq_link = entry:match('<link[^>]-rel="http://opds%-spec%.org/acquisition"[^>]-href="(.-)"')
                or entry:match('<link[^>]-href="(.-)"[^>]-rel="http://opds%-spec%.org/acquisition"')

            if acq_link then
                acq_link = unescape_xml(acq_link)
                if id == "" or not seen[id] then
                    local ext = ".epub"
                    if entry:match('type="application/x%-mobipocket%-ebook"') then
                        ext = ".mobi"
                    end
                    local dest_path = dest_dir .. "/" .. sanitize_filename(title) .. ext
                    local tmp_path = dest_path .. ".tmp"
                    local file = io.open(tmp_path, "wb")
                    if file then
                        local _, dl_code = request_url(acq_link, ltn12.sink.file(file))
                        if tonumber(dl_code) == 200 and (lfs.attributes(tmp_path, "size") or 0) > 0 then
                            os.remove(dest_path)
                            os.rename(tmp_path, dest_path)
                            if id ~= "" then append_seen(id) end
                            downloaded = downloaded + 1
                        else
                            os.remove(tmp_path)
                        end
                    end
                end
            end
        end

        if downloaded > 0 then
            if FileManager.instance then
                FileManager.instance:onRefresh()
            end
            UIManager:show(InfoMessage:new({
                text = string.format("KinDrop synced %d item(s) into Books/KinDrop/", downloaded),
                timeout = 3,
            }))
        end
    end)

    syncing = false
    if not ok_err and err then
        -- Keep silent on background hiccups
    end
end

local orig_fm_init = FileManager.init
function FileManager:init()
    orig_fm_init(self)
    UIManager:scheduleIn(4, function()
        if NetworkMgr:isOnline() then
            sync_kindrop()
        end
    end)
end

local orig_fm_net = FileManager.onNetworkConnected
function FileManager:onNetworkConnected()
    if orig_fm_net then
        orig_fm_net(self)
    end
    UIManager:scheduleIn(2, sync_kindrop)
end
`;
}
