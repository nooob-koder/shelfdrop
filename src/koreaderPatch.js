function escapeLuaString(str) {
  return String(str || '')
    .replace(/\\/g, '\\\\')
    .replace(/"/g, '\\"')
    .replace(/\r|\n/g, '');
}

/**
 * Generate a self-contained 1-file KOReader userpatch (koreader/patches/2-kindrop-autosync.lua)
 * that hooks into the built-in OPDS plugin to silently download queued books & Morning Papers
 * into /mnt/us/documents/Books/KinDrop/ whenever KOReader starts online or Wi-Fi connects.
 */
export function buildKoreaderAutosyncLua({ baseUrl, opdsPasscode = '' }) {
  const opdsUrl = `${baseUrl.replace(/\/+$/, '')}/opds`;
  const authHeaderValue = opdsPasscode
    ? `Basic ${Buffer.from(`kindle:${opdsPasscode}`).toString('base64')}`
    : '';

  return `-- KinDrop Auto-Sync Userpatch for KOReader
-- Drop this file into your Kindle's koreader/patches/ folder once.
-- Verify it is active under: Tools -> More tools -> Patch management.
-- Downloads books into /mnt/us/documents/Books/, Morning Papers into /mnt/us/documents/Books/KinDrop/,
-- and saved web articles into /mnt/us/documents/Books/Articles/.

local userpatch = require("userpatch")
local logger = require("logger")

local OPDS_URL = "${escapeLuaString(opdsUrl)}"
local AUTH_HEADER = "${escapeLuaString(authHeaderValue)}"
local BOOKS_DIR = "/mnt/us/documents/Books"
local NEWS_DIR = "/mnt/us/documents/Books/KinDrop"
local ARTICLES_DIR = "/mnt/us/documents/Books/Articles"
local MIN_INTERVAL_SEC = 5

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

userpatch.registerPatchPluginFunc("opds", function(OPDS)
    local DataStorage = require("datastorage")
    local FileManager = require("apps/filemanager/filemanager")
    local InfoMessage = require("ui/widget/infomessage")
    local NetworkMgr = require("ui/network/manager")
    local UIManager = require("ui/uimanager")
    local http = require("socket.http")
    local https = require("ssl.https")
    local lfs = require("libs/libkoreader-lfs")
    local ltn12 = require("ltn12")
    local socketutil = require("socketutil")
    local gettext = require("gettext")

    local SEEN_FILE = DataStorage:getSettingsDir() .. "/kindrop_seen.txt"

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

    local function ensure_dir(dir)
        local accum = ""
        for part in dir:gmatch("[^/]+") do
            accum = accum .. "/" .. part
            if lfs.attributes(accum, "mode") ~= "directory" then
                lfs.mkdir(accum)
            end
        end
        return dir
    end

    local function request_url(url, sink)
        local current_url = url
        for _hop = 1, 3 do
            local client = current_url:match("^https://") and https or http
            local headers = {
                ["User-Agent"] = "KOReader-KinDrop/1.0",
            }
            if AUTH_HEADER ~= "" then
                headers["Authorization"] = AUTH_HEADER
            end
            socketutil:set_timeout(15, 45)
            local ok, code, resp_headers = client.request({
                url = current_url,
                method = "GET",
                headers = headers,
                sink = sink,
            })
            socketutil:reset_timeout()
            local num_code = tonumber(code)
            if (num_code == 301 or num_code == 302 or num_code == 307 or num_code == 308) and resp_headers and resp_headers.location then
                current_url = resp_headers.location
            else
                return ok, code
            end
        end
        return nil, "too many redirects"
    end

    local function sync_kindrop(manual)
        if syncing then return end
        if not NetworkMgr:isConnected() then
            if manual then
                UIManager:show(InfoMessage:new({ text = gettext("KinDrop: Wi-Fi is not connected."), timeout = 2 }))
            end
            return
        end

        local now = os.time()
        if not manual and (now - last_sync_ts < MIN_INTERVAL_SEC) then
            return
        end

        syncing = true
        last_sync_ts = now

        local ok_err, err = pcall(function()
            local chunks = {}
            local _feed_ok, code = request_url(OPDS_URL, ltn12.sink.table(chunks))
            if tonumber(code) ~= 200 then
                logger.warn("KinDrop OPDS fetch failed:", code)
                if manual then
                    UIManager:show(InfoMessage:new({
                        text = string.format(gettext("KinDrop sync failed (HTTP %s)"), tostring(code)),
                        timeout = 3,
                    }))
                end
                return
            end

            local xml = table.concat(chunks)
            local seen = load_seen()
            local downloaded = 0

            for entry in xml:gmatch("<entry>(.-)</entry>") do
                local id = unescape_xml(entry:match("<id>(.-)</id>") or "")
                local title = unescape_xml(entry:match("<title>(.-)</title>") or "KinDrop Book")
                local is_news = entry:match('<category[^>]-term="news"') ~= nil
                local is_article = entry:match('<category[^>]-term="article"') ~= nil
                local acq_link = entry:match('<link[^>]-rel="http://opds%-spec%.org/acquisition"[^>]-href="(.-)"')
                    or entry:match('<link[^>]-href="(.-)"[^>]-rel="http://opds%-spec%.org/acquisition"')

                if acq_link then
                    acq_link = unescape_xml(acq_link)
                    if id == "" or not seen[id] then
                        local ext = ".epub"
                        if entry:match('type="application/x%-mobipocket%-ebook"') then
                            ext = ".mobi"
                        end
                        local target_folder = BOOKS_DIR
                        if is_news then
                            target_folder = NEWS_DIR
                        elseif is_article then
                            target_folder = ARTICLES_DIR
                        end
                        local dest_dir = ensure_dir(target_folder)
                        local dest_path = dest_dir .. "/" .. sanitize_filename(title) .. ext
                        local tmp_path = dest_path .. ".tmp"
                        local file = io.open(tmp_path, "wb")
                        if file then
                            local _dl_ok, dl_code = request_url(acq_link, ltn12.sink.file(file))
                            if tonumber(dl_code) == 200 and (lfs.attributes(tmp_path, "size") or 0) > 0 then
                                os.remove(dest_path)
                                os.rename(tmp_path, dest_path)
                                if id ~= "" then append_seen(id) end
                                downloaded = downloaded + 1
                            else
                                logger.warn("KinDrop download failed:", dl_code, acq_link)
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
                    text = string.format(gettext("KinDrop synced %d item(s)!"), downloaded),
                    timeout = 3,
                }))
            elseif manual then
                UIManager:show(InfoMessage:new({
                    text = gettext("KinDrop: already up to date."),
                    timeout = 2,
                }))
            end
        end)

        syncing = false
        if not ok_err and err then
            logger.warn("KinDrop sync error:", err)
            if manual then
                UIManager:show(InfoMessage:new({
                    text = string.format(gettext("KinDrop error: %s"), tostring(err)),
                    timeout = 4,
                }))
            end
        end
    end

    local last_connected_state = NetworkMgr:isConnected()
    local watcher_started = false
    local function start_wifi_watcher()
        if watcher_started then return end
        watcher_started = true
        local function tick()
            local now_connected = NetworkMgr:isConnected()
            if now_connected and not last_connected_state then
                UIManager:scheduleIn(1, function()
                    sync_kindrop(false)
                end)
            end
            last_connected_state = now_connected
            UIManager:scheduleIn(8, tick)
        end
        UIManager:scheduleIn(8, tick)
    end

    local orig_init = OPDS.init
    function OPDS:init()
        if orig_init then orig_init(self) end
        start_wifi_watcher()
        UIManager:scheduleIn(3, function()
            if NetworkMgr:isConnected() then
                sync_kindrop(false)
            end
        end)
    end

    local orig_net = OPDS.onNetworkConnected
    function OPDS:onNetworkConnected()
        if orig_net then orig_net(self) end
        last_connected_state = true
        UIManager:scheduleIn(2, function()
            sync_kindrop(false)
        end)
    end

    local orig_resume = OPDS.onResume
    function OPDS:onResume()
        if orig_resume then orig_resume(self) end
        UIManager:scheduleIn(3, function()
            if NetworkMgr:isConnected() then
                sync_kindrop(false)
            end
        end)
    end

    if not NetworkMgr._kindrop_wifi_patched then
        NetworkMgr._kindrop_wifi_patched = true
        if NetworkMgr.turnOnWifi then
            local orig_turn_on_wifi = NetworkMgr.turnOnWifi
            function NetworkMgr:turnOnWifi(complete_callback, interactive)
                local wrapped_cb = function(...)
                    if complete_callback then
                        complete_callback(...)
                    end
                    UIManager:scheduleIn(2, function()
                        sync_kindrop(false)
                    end)
                end
                return orig_turn_on_wifi(self, wrapped_cb, interactive)
            end
        end
        if NetworkMgr.toggleWifiOn then
            local orig_toggle_on = NetworkMgr.toggleWifiOn
            function NetworkMgr:toggleWifiOn(...)
                local res = orig_toggle_on(self, ...)
                UIManager:scheduleIn(3, function()
                    if NetworkMgr:isConnected() then
                        sync_kindrop(false)
                    end
                end)
                return res
            end
        end
    end

    local orig_menu = OPDS.addToMainMenu
    function OPDS:addToMainMenu(menu_items)
        if orig_menu then orig_menu(self, menu_items) end
        menu_items.kindrop_sync = {
            text = gettext("KinDrop: Sync now"),
            sorting_hint = "search",
            callback = function()
                sync_kindrop(true)
            end,
        }
    end
end)
`;
}
