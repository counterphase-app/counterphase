#!/bin/sh
set -u
here=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd -P) || exit 1
words_file="$here/words.conf"
[ -f "$words_file" ] || words_file="$here/plugin/words.conf"
word() { sed -n "s/^$1=//p" "$words_file"; }
say() {
  if command -v awk >/dev/null 2>&1; then
    printf '%s\n' "$1" | awk '{
      if (length($0) <= 72 || $0 ~ /^[ \t]*(\/|[A-Za-z]:\\|"|https?:\/\/|sh |ssh )/) { print; next }
      ind = match($0, /^ +/) ? substr($0, 1, RLENGTH) : ""
      n = split(substr($0, length(ind) + 1), w, " "); cur = ind
      for (i = 1; i <= n; i++) {
        if (cur == ind) cur = ind w[i]
        else if (length(cur) + 1 + length(w[i]) <= 72) cur = cur " " w[i]
        else { print cur; cur = ind w[i] }
      }
      if (cur != ind || n == 0) print cur
    }'
  else printf '%s\n' "$1"; fi
}
say_err() { say "$1" >&2; }
MSG_CODEX_MCP_FAIL='Could not register the Counterphase MCP server for Codex.'
MSG_CODEX_MCP_DISABLED="A Codex MCP server named 'counterphase' already exists but is disabled. Nothing was changed. Enable or remove it, then run this again."

target=auto; market=; plugin=; market_name=; no_launch=; verbose=
while [ $# -gt 0 ]; do
  case $1 in
    claude|codex|auto) target=$1 ;;
    --marketplace) shift; [ $# -gt 0 ] || { say_err "$(word Usage)"; exit 2; }; market=$1 ;;
    --plugin) shift; [ $# -gt 0 ] || { say_err "$(word Usage)"; exit 2; }; plugin=$1 ;;
    --no-launch) no_launch=yes ;;
    --verbose|-v) verbose=yes ;;
    -h|--help) say "$(word Usage)"; exit 0 ;;
    *) say_err "$(word Usage)"; exit 2 ;;
  esac
  shift
done

if [ -z "$market" ]; then
  for dir in "$here" "$here/.." "$here/../.."; do
    if [ -f "$dir/.claude-plugin/marketplace.json" ] || [ -f "$dir/.agents/plugins/marketplace.json" ]; then
      market=$(CDPATH= cd -- "$dir" && pwd -P); break
    fi
  done
fi
[ -n "$market" ] || { say_err "$(word NoMarketSh)"; exit 1; }

# Parse top-level "name" and plugins[0].name structurally (awk, no Node/jq).
for mf in "$market/.agents/plugins/marketplace.json" "$market/.claude-plugin/marketplace.json"; do
  [ -f "$mf" ] || continue
  a=; b=
  { IFS= read -r a; IFS= read -r b; } <<EOF
$(LC_ALL=C awk '{s=s $0} END{
 n=length(s)
 for(i=1;i<=n;i++){
  c=substr(s,i,1)
  if(q){
   if(c=="\\"){t=t "\\" substr(s,++i,1);continue}
   if(c=="\""){q=0;if(w){if(k=="name"&&d==1&&m=="")m=t;else if(k=="name"&&d==3&&g&&p=="")p=t;w=0};continue}
   t=t c;continue}
  if(c=="\""){q=1;t="";continue}
  if(c=="{"){w=0;d++;continue}
  if(c=="}"){d--;continue}
  if(c=="["){if(k=="plugins"&&d==1)g=1;w=0;d++;continue}
  if(c=="]"){if(d==2)g=0;d--;continue}
  if(c==":"){k=t;w=1;continue}
  if(c==","){if(d==2)g=0;w=0;continue}
 }
 print m; print p}' "$mf")
EOF
  market_name=$a
  [ -n "$plugin" ] || plugin=$b
  case "$market_name:$plugin" in :*|*:|*\\*) say_err "$(word NoMarketSh)"; exit 1;; esac
  break
done
: "${plugin:=counterphase}" "${market_name:=counterphase-trial}"

if [ "$target" = auto ]; then
  if command -v claude >/dev/null 2>&1; then target=claude
  elif command -v codex >/dev/null 2>&1; then target=codex
  else say_err "$(word NoCli)"; exit 1; fi
fi

run_q() {
  if [ -n "$verbose" ]; then "$@"; return $?; fi
  out=$("$@" 2>&1); code=$?
  [ "$code" -eq 0 ] || [ -z "$out" ] || printf '%s\n' "$out" >&2
  return "$code"
}

if [ "$target" = claude ]; then
  command -v claude >/dev/null 2>&1 || { say_err "$(word MissingClaude)"; exit 1; }
  run_q claude plugin install "$plugin" --marketplace "$market" --json || { say_err "$(word ClaudeFail)"; exit 1; }
  say "$(word ClaudeOk)"
  if [ -z "$no_launch" ] && [ -t 0 ] && [ -t 1 ]; then say "$(word ClaudeStart)"; exec claude "$(word SetupPrompt)"; fi
  say "$(word ClaudeNext)"; exit 0
fi

command -v codex >/dev/null 2>&1 || { say_err "$(word MissingCodex)"; exit 1; }
run_q codex plugin marketplace add "$market" || { say_err "$(word CodexFail)"; exit 1; }
run_q codex plugin add "${plugin}@${market_name}" || { say_err "$(word CodexFail)"; exit 1; }

mcp_runner=; mcp_script=
if [ -f "$market/plugin/counterphase.sh" ]; then mcp_runner=sh; mcp_script="$market/plugin/counterphase.sh"
elif [ -f "$here/counterphase.sh" ]; then mcp_runner=sh; mcp_script="$here/counterphase.sh"
elif [ -f "$market/web/counterphase.mjs" ]; then mcp_runner=node; mcp_script="$market/web/counterphase.mjs"
fi

mcp_out=$(codex mcp get counterphase --json 2>&1); mcp_rc=$?
if [ "$mcp_rc" -eq 1 ] && [ "$mcp_out" = "$(word CodexMcpNotfound)" ]; then
  [ -n "$mcp_script" ] || { say_err "$(word CodexMcpLauncher)"; exit 1; }
  run_q codex mcp add counterphase -- "$mcp_runner" "$mcp_script" mcp || { say_err "$MSG_CODEX_MCP_FAIL"; exit 1; }
elif [ "$mcp_rc" -eq 0 ]; then
  flat=$(printf '%s\n' "$mcp_out" | tr '\n' ' ')
  if printf '%s\n' "$flat" | grep -q '"enabled"[[:space:]]*:[[:space:]]*false'; then
    say_err "$MSG_CODEX_MCP_DISABLED"; exit 1
  fi
  for field in '"name"[[:space:]]*:[[:space:]]*"counterphase"' '"enabled"[[:space:]]*:[[:space:]]*true' '"type"[[:space:]]*:[[:space:]]*"stdio"'; do
    printf '%s\n' "$flat" | grep -Eq "$field"'[[:space:]]*[,}]' || { say_err "$(word CodexMcpConflict)"; exit 1; }
  done
  cmd=$(printf '%s\n' "$flat" | sed -n 's/.*"command"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p')
  args=$(printf '%s\n' "$flat" | sed -n 's/.*"args"[[:space:]]*:[[:space:]]*\[\([^]]*\)\].*/\1/p')
  a1=$(printf '%s\n' "$args" | sed -n 's/^[[:space:]]*"\([^"]*\)"[[:space:]]*,[[:space:]]*"\([^"]*\)"[[:space:]]*$/\1/p')
  a2=$(printf '%s\n' "$args" | sed -n 's/^[[:space:]]*"\([^"]*\)"[[:space:]]*,[[:space:]]*"\([^"]*\)"[[:space:]]*$/\2/p')
  if [ "$cmd" = sh ] && [ "$a1" = "./counterphase.sh" ] && [ "$a2" = mcp ]; then
    :
  else
    [ -n "$mcp_runner" ] && [ "$cmd" = "$mcp_runner" ] && [ "$a1" = "$mcp_script" ] && [ "$a2" = mcp ] || { say_err "$(word CodexMcpConflict)"; exit 1; }
  fi
else
  say_err "$(word CodexMcpLookup)"; exit 1
fi
say "$(word CodexOk)"
if [ -z "$no_launch" ] && [ -t 0 ] && [ -t 1 ]; then say "$(word CodexStart)"; exec codex "$(word SetupPrompt)"; fi
say "$(word CodexNext)"
