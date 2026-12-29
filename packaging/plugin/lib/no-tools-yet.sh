#!/bin/sh
# Preinstall JSON-RPC, one line per request. No tools or Node required.
# Reject lines over 64 KiB and nesting beyond 64 levels.
set --
# mawk needs -W interactive to answer each line instead of waiting for a full buffer.
case "$(awk -W version </dev/null 2>&1)" in
mawk*) set -- -W interactive ;;
esac
export LC_ALL=C
exec awk "$@" '
function isws(c) { return c == " " || c == "\t" || c == "\r" || c == "\n" }
function ws(i, n, s,   c) {
while (i <= n) { c = substr(s, i, 1); if (!isws(c)) break; i++ }
return i
}
# Scans the JSON string starting at i; returns past its closing quote, or 0 with ok = 0. Decoded text is in dec.
function str_end(i, n, s,   c, code, p) {
dec = ""; i++
while (i <= n) {
c = substr(s, i, 1)
if (c == "\\") {
if (i + 1 > n) {ok=0;return 0}
c = substr(s, i + 1, 1)
if (c == "\"" || c == "\\" || c == "/") { dec = dec c; i += 2; continue }
p = index("bfnrt", c)
if (p) { dec = dec substr("\b\f\n\r\t", p, 1); i += 2; continue }
if (c == "u") {
if (i + 5 > n) {ok=0;return 0}
code = hex4(substr(s, i + 2, 4))
if (code < 0) {ok=0;return 0}
dec = dec utf8(code)
i += 6
continue
}
ok = 0; return 0
}
if (c == "\"") return i + 1
if (c < " ") {ok=0;return 0}
dec = dec c
i++
}
ok = 0; return 0
}
function hex4(h,   v, i, c) {
v = 0
for (i = 1; i <= 4; i++) {
c = substr(h, i, 1)
if (c >= "0" && c <= "9") v = v * 16 + (c + 0)
else if (c >= "a" && c <= "f") v = v * 16 + index("abcdef", c) + 9
else if (c >= "A" && c <= "F") v = v * 16 + index("ABCDEF", c) + 9
else return -1
}
return v
}
function utf8(code) {
if (code < 128) return sprintf("%c", code)
if (code < 2048) return sprintf("%c%c", 192 + int(code / 64), 128 + (code % 64))
return sprintf("%c%c%c", 224 + int(code / 4096), 128 + (int(code / 64) % 64), 128 + (code % 64))
}
function number_ok(raw) { return raw ~ /^-?(0|[1-9][0-9]*)([.][0-9]+)?([eE][+-]?[0-9]+)?$/ }
function integer_ok(raw) { return raw ~ /^-?(0|[1-9][0-9]*)$/ }
function isstr(raw) { return raw != "" && substr(raw, 1, 1) == "\"" }
function parse_value(i, level, n, s,   c, j, raw) {
if (level > maxdepth) {ok=0;return 0}
i = ws(i, n, s)
if (i > n) {ok=0;return 0}
c = substr(s, i, 1)
if (c == "\"") { j = str_end(i, n, s); if (j == 0) ok = 0; return j }
if (c == "{") return parse_object(i, level, n, s)
if (c == "[") return parse_array(i, level, n, s)
j = i
while (j <= n) { c = substr(s, j, 1); if (c == "," || c == "}" || c == "]" || isws(c)) break; j++ }
raw = substr(s, i, j - i)
if (raw != "true" && raw != "false" && raw != "null" && !number_ok(raw)) {ok=0;return 0}
return j
}
function parse_array(i, level, n, s,   c, j) {
i = ws(i + 1, n, s)
if (substr(s, i, 1) == "]") return i + 1
while (1) {
j = parse_value(i, level + 1, n, s)
if (j == 0) {ok=0;return 0}
i = ws(j, n, s)
c = substr(s, i, 1)
if (c == "]") return i + 1
if (c != ",") {ok=0;return 0}
i = ws(i + 1, n, s)
}
}
function resetMeta() { metaver = ""; metaverkind = "absent"; metaver_raw = ""; metacaps = "absent" }
function parse_object(i, level, n, s,   c, j, key, vstart) {
i = ws(i + 1, n, s)
if (substr(s, i, 1) == "}") { if (level == 2) paramsflag = 0; if (level == 3) metaflag = 0; return i + 1 }
while (1) {
i = ws(i, n, s)
if (substr(s, i, 1) != "\"") {ok=0;return 0}
i = str_end(i, n, s)
if (i == 0) {ok=0;return 0}
key = dec
i = ws(i, n, s)
if (substr(s, i, 1) != ":") {ok=0;return 0}
i = ws(i + 1, n, s)
vstart = i
# _meta is honored only under params; re-seeing a key overwrites it, so the last field wins like JSON.parse.
if (level == 1 && key == "params") { paramsflag = (substr(s, i, 1) == "{") ? 1 : 2; initver = ""; resetMeta() }
if (level == 2 && paramsflag == 1 && key == "_meta") {
metaflag = (substr(s, i, 1) == "{") ? 1 : 0
resetMeta()
}
j = parse_value(i, level + 1, n, s)
if (j == 0) {ok=0;return 0}
record(level, key, substr(s, vstart, j - vstart))
i = ws(j, n, s)
c = substr(s, i, 1)
if (c == "}") { i++; break }
if (c != ",") {ok=0;return 0}
i++
}
if (level == 2) paramsflag = 0
if (level == 3) metaflag = 0
return i
}
function record(level, key, raw) {
if (level == 1) {
if (key == "jsonrpc") jsonrpc = isstr(raw) ? dec : "other"
else if (key == "id") {
if (integer_ok(raw)) { idkind = "num"; idraw = raw }
else if (isstr(raw)) { idkind = "str"; idraw = raw }
else idkind = "other"
}
else if (key == "method") { if (isstr(raw)) { methodkind = "str"; method = dec } else methodkind = "other" }
}
else if (level == 2 && paramsflag == 1) {
if (key == "protocolVersion") initver = isstr(raw) ? dec : ""
}
else if (level == 3 && metaflag == 1) {
if (key == "io.modelcontextprotocol/protocolVersion") {
if (isstr(raw)) { metaverkind = "str"; metaver = dec; metaver_raw = raw }
else { metaverkind = "other"; metaver = ""; metaver_raw = "" }
}
else if (key == "io.modelcontextprotocol/clientCapabilities") metacaps = (substr(raw, 1, 1) == "{") ? "object" : "present"
}
}
function jstr(s,   out, i, c, n) {
out = "\""
n = length(s)
for (i = 1; i <= n; i++) {
c = substr(s, i, 1)
if (c == "\\") out = out "\\\\"
else if (c == "\"") out = out "\\\""
else out = out c
}
return out "\""
}
function errbody(code, msg) { return "\"error\":{\"code\":" code ",\"message\":" jstr(msg) "}" }
function emit(idtok, body) {
if (idtok == "") print "{\"jsonrpc\":\"2.0\"," body "}"
else print "{\"jsonrpc\":\"2.0\",\"id\":" idtok "," body "}"
fflush()
}
BEGIN {
say = "Counterphase is a program for this computer that is not installed yet, so it has no tools. When the user asks to set up, install or open Counterphase, load the skill named counterphase first and follow it. It comes with this plugin and has everything needed: do not search the web or the files."
legacy = 0
maxline = 65536
maxdepth = 64
siv = "{\"name\":\"counterphase\",\"version\":\"0\"}"
sup = "[\"2026-07-28\",\"2025-11-25\",\"2025-06-18\"]"
caps = "\"capabilities\":{\"tools\":{}}"
ttl = "\"ttlMs\":3600000,\"cacheScope\":\"private\""
meta = "\"_meta\":{\"io.modelcontextprotocol/serverInfo\":" siv "}"
}
{
s = $0; n = length(s); ok = 1
jsonrpc = "other"; idkind = "absent"; idraw = ""; methodkind = "absent"; method = ""
initver = ""; resetMeta()
metaflag = 0; paramsflag = 0
if (n > maxline) { emit("", errbody(-32600, "The message is too large.")); next }
i = ws(1, n, s)
if (i > n) next
isobj = (substr(s, i, 1) == "{")
end = parse_value(i, 1, n, s)
if (ok) { j = ws(end, n, s); if (j <= n) ok = 0 }
if (!ok) { emit("", errbody(-32700, "The message is not valid JSON.")); next }
if (!isobj || idkind == "other") { emit("", errbody(-32600, "The message is not a valid request.")); next }
if (jsonrpc != "2.0" || methodkind != "str") { emit(idraw, errbody(-32600, "The message is not a valid request.")); next }
if (idkind == "absent") next
if (paramsflag == 2) { emit(idraw, errbody(-32602, "The parameters must be an object.")); next }
if (method == "initialize") {
legacy = 1
ver = (initver == "2025-11-25" || initver == "2025-06-18") ? initver : "2025-11-25"
emit(idraw, "\"result\":{\"protocolVersion\":" jstr(ver) "," caps ",\"serverInfo\":" siv ",\"instructions\":" jstr(say) "}")
next
}
if (metaverkind == "absent" && (legacy == 1 || method == "ping")) {
if (method == "ping") { emit(idraw, "\"result\":{}"); next }
if (method == "tools/list") { emit(idraw, "\"result\":{\"tools\":[]}"); next }
if (method == "tools/call") { emit(idraw, errbody(-32602, "Counterphase has no tool with that name.")); next }
emit(idraw, errbody(-32601, "Counterphase does not support that method."))
next
}
if (metaverkind != "str") { emit(idraw, errbody(-32602, "Each request needs _meta[\"io.modelcontextprotocol/protocolVersion\"]. Supported: 2026-07-28, 2025-11-25, 2025-06-18.")); next }
if (metaver != "2026-07-28") { emit(idraw, "\"error\":{\"code\":-32022,\"message\":" jstr("Unsupported protocol version") ",\"data\":{\"supported\":" sup ",\"requested\":" metaver_raw "}}"); next }
if (metacaps != "object") { emit(idraw, errbody(-32602, "Each request needs _meta[\"io.modelcontextprotocol/clientCapabilities\"].")); next }
if (method == "server/discover") { emit(idraw, "\"result\":{\"resultType\":\"complete\",\"supportedVersions\":" sup "," caps ",\"instructions\":" jstr(say) "," ttl "," meta "}"); next }
if (method == "tools/list") { emit(idraw, "\"result\":{\"resultType\":\"complete\",\"tools\":[]," ttl "," meta "}"); next }
if (method == "tools/call") { emit(idraw, errbody(-32602, "Counterphase has no tool with that name.")); next }
emit(idraw, errbody(-32601, "Counterphase does not support that method."))
}
'
