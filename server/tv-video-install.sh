#!/bin/bash
# tv-video-install.sh - puts tv-video (Niconico videos for the players of VRChat) and its page on a server, or takes them away again.
#
#   /usr/local/lib/tv-video/                 tv-video.mjs, and this script as install.sh
#   /etc/systemd/system/tv-video.service     and tv-video.socket: the way from nginx to it, /run/tv-video.sock
#   /etc/tv-video/                           root 600, the folder 700, and never printed:
#       secret                               what the addresses are signed with. Never replaced: the addresses in a world come from it
#       turnstile                            the two keys of Cloudflare's check for the page, or it is not there. The page works without it
#   /var/www/tv-video/                       the page and the clips
#   /var/lib/private/tv-video/               how often something was played, by the day: tv-video itself writes it. It goes with "remove"
#   /etc/nginx/sites-available/tv-video.conf the vhost, and its link in sites-enabled
# Needs systemd, nginx 1.25.1 or later that runs as www-data and reads sites-enabled (Debian's own does), Node.js 20.19 or later as /usr/bin/node,
# curl, openssl, and in /etc/letsencrypt/live a certificate for the name. Nothing else on the server is touched. nginx is reloaded, not restarted.
# When something fails, everything is put back as it was. No copies stay. What is in one of these places and is not ours is never overwritten or
# removed.
#
# As root:
#   ready <folder> <name> [<name 2>]            could it be installed? Changes nothing. In the folder: what is next to this script, and video/
#   install <folder> <name> [<name 2>] [new]    new = make a secret when there is none. name 2: another name that leads straight to this
#                                               server, for players and worlds, when the page is to stand behind a proxy (tv-video.conf)
#   secret                                      the secret to stdout: only into a pipe, never to a screen
#   take-secret                                 the secret from stdin
#   turnstile                                   the two keys from stdin, each in a line, first the one for the page; the word off = without the check
#   check                                       what is here, and does it work
#   remove [all]                                all = /etc/tv-video as well: then the addresses in a world are worth nothing any more
# Later, without the folder: sudo /usr/local/lib/tv-video/install.sh check | remove
set -euo pipefail
umask 022
[ "$(id -u)" = 0 ] || { echo "REFUSED: run it as root (sudo)" >&2; exit 3; }
L=/usr/local/lib/tv-video
U=/etc/systemd/system/tv-video.service
S=/etc/systemd/system/tv-video.socket
P=/run/tv-video.sock
C=/etc/tv-video
K=$C/secret
W=/var/www/tv-video
N=/etc/nginx
V=$N/sites-available/tv-video.conf
E=$N/sites-enabled/tv-video.conf
PAGE='f ((en|a)/)?[A-Za-z0-9.-]+\.(html|css|js|svg|ico|png|jpg|webp|woff2|txt|xml)|d (en|a|notice)|f notice/[a-z]+\.ts'         # what may be in video/ and $W
BOTH="tv-video.service tv-video.socket"
declare -A ran began
no() { echo "REFUSED: $*; nothing was changed" >&2; exit 3; }
sound() { # is it a secret? 64 hex digits, then the end of the line, and nothing else
  local s LC_ALL=C; [ "$(wc -c < "$1")" = 65 ] && IFS= read -r s < "$1" && [[ $s =~ ^[0-9a-f]{64}$ ]]
}
good() { [ -f $K ] && sound $K; }
names() { [ ! -f $V ] || sed -nE '/^ *server_name +([a-z0-9. -]+);$/{s//\1/p;q}' $V; }                        # one, or two
pid() { systemctl show -p MainPID --value tv-video.service; }
there() { [ -e "$1" ] || [ -L "$1" ]; }
ours() { ! there $1 || { [ -f $1 ] && [ ! -L $1 ] && grep -q "$3" <(head -n $2 $1); }; }             # ours <file> <so many lines> <what is in them>, or not there
only() { ! there $1 || { [ -d $1 ] && [ ! -L $1 ] && [ -z "$(find $1 -mindepth 1 -printf '%y %P\n' | grep -Evx "$2")" ]; }; }     # only <folder> <what may be in it>, or not there
mine() { # is what is here ours, or nothing?
  ours $U 99 'tv-video\.mjs' && ours $S 99 '^ListenStream=/run/tv-video\.sock$' && ours $V 9 '^# tv-video:' &&
    { ! there $P || there $S; } && { ! there $E || [ "$(readlink $E)" = ../sites-available/tv-video.conf ]; } &&
    only $L 'f (tv-video\.mjs|install\.sh|\.new)' && ours $L/tv-video.mjs 9 '^// tv-video[ :(]' && ours $L/install.sh 9 '^# tv-video-install\.sh - ' &&
    only $C 'f (secret|turnstile)' &&
    only $W "$PAGE" && { ! there $W || grep -qs 'id="address"' $W/index.html; }
}
others() { # from what nginx itself reads, without our own file: "taken <file>" for a vhost with a name of ours, "sized" when somebody says how long names are
  nginx -T 2>/dev/null | /usr/bin/node -e 'const [ours, ...names] = process.argv.slice(1), t = require("fs").readFileSync(0, "utf8").split(/^# configuration file (.+):$/m);
    for (let i = 1; i < t.length; i += 2) {
      const x = t[i] === ours ? "" : t[i + 1].replace(/(^|[\s;{}])#.*$/gm, "$1");      // without the comments
      if ([...x.matchAll(/\bserver_name\s+([^;]+);/g)].some(m => m[1].split(/\s+/).some(n => names.includes(n)))) console.log("taken " + t[i]);
      if (/(^|[\s;{}])server_names_hash_bucket_size\s/.test(x)) console.log("sized");
    }' $E $NAME $PLAY
}
covers() { # covers <certificate>: is it valid, for each name?
  local n
  [ -e "$1" ] && openssl x509 -in "$1" -noout -checkend 0 > /dev/null || return 1
  for n in $NAME $PLAY; do openssl x509 -in "$1" -noout -checkhost $n | grep -q 'does match' || return 1; done
}
twice() { grep -E "conflicting server name \"($NAME|${PLAY:-$NAME})\"" "$T/nginx"; }
trial() { # would nginx take the new vhost, with everything that is here? Only this one process sees it there. (set -e does not count in here)
  : > "$T/nginx"
  mkdir "$T/enabled" && cp -a $N/sites-enabled/. "$T/enabled/" && rm -f "$T/enabled/tv-video.conf" && cp "$T/new/tv-video.conf" "$T/enabled/" &&
    unshare --mount bash -c "mount --bind '$T/enabled' $N/sites-enabled && exec nginx -T" 2> "$T/nginx" |
      sed -nE "s/^ *user +([A-Za-z0-9_-]+).*/user \\1/p; s|^# configuration file $E.*|read|p" > "$T/facts" && ! twice > /dev/null
}
fine() { nginx -t 2> "$T/nginx" || no "nginx -t fails before any change: $(grep -m 1 '\[emerg\]' "$T/nginx" | cut -c1-200)"; }
short() { sha256sum | cut -c1-16; }
keyed() { [ -s "$1" ] && echo "yes, $(grep -c . "$1") line(s), $(cat $K "$1" | sha256sum | cut -c1-8)" || echo none; }      # only good for comparing two servers
status() { curl -fsS --max-time 2 --unix-socket $P http://tv-video/status${1:-} 2>/dev/null; }       # from the program itself, without nginx. .json: the one for everybody
answers() { # does it, within 12 s? While it is not there whoever asks is let in all the same, and waits: so this goes by the clock
  local end=$((SECONDS + 12))
  while [ $SECONDS -lt $end ]; do case "$(status)" in *'"begun"'*) return 0 ;; esac; sleep 0.5; done
  return 1
}
off() { local u; systemctl stop $BOTH 2>/dev/null || true; for u in $BOTH; do systemctl disable --quiet $u 2>/dev/null || true; done; }     # each on its own: when one is missing, the other one goes all the same
restart() { # restart [way]: a new process that answers and stays, and the one before is gone. way = its way in is made anew as well
  local before now; before=$(pid)
  [ -z "${1:-}" ] || systemctl stop $BOTH 2>/dev/null || true
  systemctl restart tv-video.service 2>/dev/null || true                 # that starts the socket, too
  answers || return 1
  now=$(pid); sleep 2
  [ "$now" != 0 ] && [ "$now" != "$before" ] && [ "$(pid)" = "$now" ] && systemctl is-active -q tv-video.service && systemctl is-active -q tv-video.socket
}

ask() { # ask <file, or a whole address> [more for curl] -> the status; the answer is in $T/got, and why there is none in $T/why. The way of everybody, only that the names lead to this server
  local f=$1; shift; [[ $f = https://* ]] || f=https://$NAME$f
  curl -sS -o "$T/got" -w '%{http_code}' --max-time 20 --resolve "$NAME:443:127.0.0.1" --resolve "${PLAY:-$NAME}:443:127.0.0.1" "$@" "$f" 2> "$T/why" || true
}
works() { # works [new]: the program, and everything through nginx. Prints one line, and what is wrong
  local bad="" base r v k at=https://${PLAY:-$NAME} odd=sm9.zzzz.AAAAAAAAAAAAAAAAAAAAAA
  answers || { echo "  tv-video does not answer"; return 1; }
  r=$(ask / -D "$T/head"); [ "$r" != 000 ] || { echo "  https://$NAME CANNOT BE OPENED HERE: $(head -n 1 "$T/why" | cut -c1-160)"; return 1; }
  [ "$r" = 200 ] && grep -q 'id="address"' "$T/got" || bad+=" page"
  ! grep -qi '^x-robots-tag:' "$T/head" || bad+=" page(noindex)"
  [ ! -s $C/turnstile ] || able || bad+=" page(turnstile)"
  [ "$(ask /status.json -D "$T/head")" = 200 ] && grep -q '^{"v":1,' "$T/got" && grep -qi '^x-robots-tag: noindex' "$T/head" || bad+=" state"
  [ "$(ask /make)" = 403 ] && [ "$(ask /make -d x)" = 400 ] || bad+=" make"
  [ "$(ask $at/notice/none.ts)" = 200 ] && cmp -s "$T/got" $W/notice/none.ts || bad+=" clip"
  for r in /status /index.html /nothing /v/ /w/; do [ "$(ask $r)" = 404 ] || bad+=" $r"; done
  for r in https://$NAME ${PLAY:+$at}; do
    [ "$(ask $r/v/$odd/play.m3u8)" = 403 ] || bad+=" signature"
    [ "$(ask $r/w/AAAAAAAAAAAAAAAA/u0000.png)" = 403 ] || bad+=" world-key"
  done
  if [ -n "$PLAY" ]; then                        # what the one name has, and the other one has not
    [ "$(ask $at/status.json)" = 200 ] || bad+=" $at/status.json"
    [ "$(ask $at/ -D "$T/head")" = 302 ] && tr -d '\r' < "$T/head" | grep -qix "location: https://$NAME/" || bad+=" $at/"
    for r in $at/make $at/robots.txt /notice/none.ts /v/$odd/v.000000000000.1.cmfv; do [ "$(ask $r)" = 404 ] || bad+=" $r"; done
  fi
  [ -z "$bad" ] || { echo "  NOT AS IT SHOULD BE:$bad"; return 1; }
  # one real video, the oldest one there is. The site may be down, or want no more questions: that is no reason to go back. Anything else is one:
  # "changed" may well be our own mistake, and so is "busy" by our own count (OURS) when the program has only just begun ("works new")
  r=$(ask /make -H 'Content-Type: application/json' -d '{"text":"sm9"}'); cp "$T/got" "$T/made"
  base=$(sed -nE "s|^\{\"ok\":true,.*\"path\":\"(${PLAY:+$at}/v/[^\"]+/)play\.m3u8\".*|\1|p" "$T/made")
  if [ -z "$base" ]; then
    [ "$r" = 200 ] && grep -Eq '^\{"ok":false,"why":"(busy|down)","code":"[^"]*"\}$' "$T/made" && { [ -z "${1:-}" ] || ! grep -q '"code":"OURS"' "$T/made"; } || { echo "  A VIDEO DOES NOT PLAY: $r $(cut -c1-90 "$T/made")"; return 1; }
    echo "  answers through nginx; A VIDEO COULD NOT BE TRIED: $(cut -c1-80 "$T/made")"; return 0
  fi
  [ "$(ask "${base}play.m3u8")" = 200 ] && grep -q "^${base}main.m3u8$" "$T/got" || bad+=" play"
  [ "$(ask "${base}main.m3u8")" = 200 ] && v=$(grep -E "^${base}v(\.[0-9a-f]{12})?\.m3u8$" "$T/got") || { v=""; bad+=" main"; }
  [ -n "$v" ] && [ "$(ask "$v")" = 200 ] && grep -q '^#EXT-X-ENDLIST' "$T/got" && k=$(sed -nE 's/^#EXT-X-KEY:.*URI="(v[^"]*\.key)".*/\1/p' "$T/got") || { k=""; bad+=" list"; }
  [ -n "$k" ] && [ "$(ask "$base$k")" = 200 ] && [ "$(stat -c %s "$T/got")" = 16 ] || bad+=" key"
  # an address from before there were two names
  [ -z "$PLAY" ] || { [ "$(ask "${base#"$at"}play.m3u8")" = 200 ] && grep -q "^${base}main.m3u8$" "$T/got"; } || bad+=" play(first name)"
  [ -z "$bad" ] || { echo "  A VIDEO DOES NOT PLAY:$bad"; return 1; }
  echo "  answers through nginx, and a video plays (sm9)"
}
able() { grep -rqsF 'challenges.cloudflare.com/turnstile' $W; }                                      # does the page know how to ask for a token? Without one everybody would have only the few looks
check_keys() { # check_keys [file]: are they good? Asked in the same surroundings as the service has. None of them is said
  local f=${1:-$C/turnstile}
  [ -s "$f" ] || { echo "  turnstile: none"; return 0; }
  timeout 40 systemd-run --quiet --pipe --wait --collect -p DynamicUser=yes -p ProtectSystem=strict -p ProtectHome=yes -p NoNewPrivileges=yes -p "LoadCredential=turnstile:$f" \
    /usr/bin/node $L/tv-video.mjs turnstile < /dev/null 2>/dev/null | sed 's/^/  /' || echo "  turnstile: could not be asked for"
}
write() { # write <the two keys, or nothing>: is it so now?
  if [ -s "$1" ]; then install -o root -g root -m 600 "$1" $C/turnstile && cmp -s "$1" $C/turnstile; else rm -f $C/turnstile; fi
}
keys() { # keys <file>: are these the two keys, first the one for the page? That one is shown to everybody. It has 32 characters at most, the secret one has more
  local two; read -r -d '' -a two < "$1" || true
  [ ${#two[@]} = 2 ] && [[ ${two[0]} =~ ^[0-9]x[A-Za-z0-9_-]{16,30}$ && ${two[1]} =~ ^[0-9]x[A-Za-z0-9_-]{16,100}$ ]] && [ "${two[0]}" != "${two[1]}" ]
}
has() { # does the running one have the keys that are in $C/turnstile?
  local k=null; [ ! -s $C/turnstile ] || ! keys $C/turnstile || k="\"$(head -n 1 $C/turnstile)\""
  [[ "$(status .json)" = *"\"check\":$k"* ]]
}
unchange() {
  if write "$T/before" && restart && has; then echo "NOT DONE; tv-video runs again as before"
  else kept=yes; echo "NOT DONE, AND TV-VIDEO DOES NOT RUN AS BEFORE: systemctl status tv-video. The keys of before are in $T/before (nothing in it = there were none)"; fi
}
say() { # what is here. The lines that begin with "same" have to be the same on every server with the same names
  echo "same name $NAME${PLAY:+, for players $PLAY}"
  echo "same program $(short < $L/tv-video.mjs), units $(cat $U $S | short), vhost $(grep -v '^server_names_hash_bucket_size' $V | short)"
  echo "same page $(cd $W && find . -type f | sort | xargs sha256sum | short), $(find $W -type f | wc -l) files"
  good && echo "same secret, its SHA-256 begins with $(cut -c1-8 <<< "$(sha256sum < $K)")" || echo "same secret MISSING OR WRONG"
  echo "same turnstile $(keyed $C/turnstile)"
  echo "  service $(systemctl is-active tv-video.service)/$(systemctl is-enabled tv-video.service 2>/dev/null), socket $(systemctl is-active tv-video.socket)/$(systemctl is-enabled tv-video.socket 2>/dev/null), started again by itself $(systemctl show -p NRestarts --value tv-video.service) times, memory $(ps -o rss= -p "$(pid)" 2>/dev/null | awk '{printf "%.0f MB", $1/1024}'), node $(/usr/bin/node --version), relay $(status .json | grep -oE '"relay":(true|false)' | sed 's/.*true/on/; s/.*false/off/' || echo "not known")"
}

T=$(mktemp -d /root/tv-video-install.XXXXXX)
X=""                                             # beside $W while the page is changed
SITE="$V $E"                                     # what is changed here:
PROGRAM="$L $U $S $W $C/turnstile"
changing=no                                      # yes = $SITE may have been changed,
program=no                                       # and yes = $PROGRAM as well
made=no                                          # the secret is new,
folder=no                                        # and its folder
turning=""                                       # yes = the keys are just being changed
kept=no
keep() { # copies of all that, and how the two units were
  mkdir "$T/old"; for f in $SITE $PROGRAM; do if there $f; then cp -a --parents $f "$T/old"; fi; done
  for u in $BOTH; do ran[$u]=$(systemctl is-active $u 2>/dev/null || true); began[$u]=$(systemctl is-enabled $u 2>/dev/null || true); done
  changing=yes
}
forgotten() { systemctl reset-failed $BOTH 2>/dev/null || true; systemctl clean --what=runtime --what=state tv-video.service 2>/dev/null || true; }       # what it keeps in /run and in /var/lib. It has to be off
back() {
  echo "going back to how it was"
  local f u what=$SITE
  if [ $program = yes ]; then
    what+=" $PROGRAM"
    systemctl stop $BOTH 2>/dev/null
    [ -e "$T/old$U" ] || { off; forgotten; }                              # there was none. Before the files go: it takes the links away
  fi
  for f in $what; do
    rm -rf "${f:?}"
    if there "$T/old$f"; then cp -aT "$T/old$f" "$f" || { kept=yes; echo "COULD NOT PUT BACK $f: the copy is in $T/old$f"; }; fi
  done
  [ $made = no ] || rm -f "${K:?}"
  [ $folder = no ] || rmdir $C
  if [ $program = yes ]; then
    systemctl daemon-reload; systemctl reset-failed $BOTH 2>/dev/null
    if [ -e $U ]; then
      for u in $BOTH; do
        if [ "${began[$u]}" = enabled ]; then systemctl enable --quiet $u; else systemctl disable --quiet $u 2>/dev/null; fi
        [[ "${ran[$u]}" != activ* ]] || systemctl start $u               # or "activating": it was on its way
      done
      if [[ "${ran[tv-video.service]}" = activ* ]]; then answers && echo "the version from before answers" || echo "THE VERSION FROM BEFORE DOES NOT ANSWER: systemctl status tv-video"
      else echo "the version from before is here again, and off, as it was"; fi
    else rm -f $P; echo "there was none: tv-video is off again"; fi
  fi
  if nginx -t 2>/dev/null; then systemctl reload nginx 2>/dev/null && echo "nginx: as before, reloaded" || echo "nginx: its files are as before; it is not running"; else echo "nginx -t FAILS, although its files are the old ones; not reloaded, it goes on with what it has"; fi
}
finish() { # also when a command fails in between, or the connection breaks
  local r=$?
  trap - EXIT; trap '' HUP INT PIPE TERM; set +e
  [ -z "$turning" ] || unchange
  if [ $changing = yes ]; then back; elif [ $made = yes ] && [ $changing = no ]; then rm -f "${K:?}"; [ $folder = no ] || rmdir $C; fi
  [ -z "$X" ] || rm -rf "${X:?}"
  [ $kept = yes ] || rm -rf "${T:?}"
  exit $r
}
trap finish EXIT; trap 'exit 129' HUP; trap 'exit 130' INT; trap 'exit 141' PIPE; trap 'exit 143' TERM

case "${1:-}" in ready|install|take-secret|turnstile|remove) exec 9> /run/tv-video-install.lock; flock -n 9 || no "somebody else is at it" ;; esac
case "${1:-}" in
secret)
  [ ! -t 1 ] || no "this is a screen"
  good || no "there is no secret here"
  cat $K ;;

take-secret)
  umask 077
  tr -d '\r' > "$T/secret"
  sound "$T/secret" || no "that is no secret"
  mine || no "something here is not ours"
  if good; then cmp -s "$T/secret" $K && echo "the secret is here already" || no "there is another secret here (remove all, if it is not needed)"
  elif there $K; then no "$K is there, but it is no secret (64 hex digits)"
  else install -d -o root -g root -m 700 $C; install -o root -g root -m 600 "$T/secret" $K; echo "the secret is here now"; fi ;;

turnstile)
  [ -e $U ] && good && mine || no "tv-video is not here"
  [ ! -t 0 ] || no "it comes through a pipe"
  umask 077
  tr -d '\r' | sed '/^[[:space:]]*$/d' > "$T/value"
  # nothing at all is no "off": whatever stands at the left of the pipe may have failed
  if [ "$(cat "$T/value")" = off ]; then : > "$T/value"
  else
    keys "$T/value" || no "neither off, nor two keys, each in a line: first the one for the page (site key), then the secret one"
    able || no "the page that is here knows nothing of it"
  fi
  grep -q '^LoadCredential=turnstile:' $U || no "the version that is here knows nothing of it"
  # and nothing is changed before Cloudflare has said that the second one is a secret key
  check_keys "$T/value" > "$T/keys"
  ! grep -q 'invalid-input-secret' "$T/keys" || no "Cloudflare does not know the second key. First comes the one for the page (site key), then the secret one"
  [ ! -s "$T/value" ] || grep -Eq 'turnstile: (good|ONLY FOR TESTS)' "$T/keys" || { cat "$T/keys"; no "Cloudflare could not be asked whether the second key is good. Try it again later"; }
  if there $C/turnstile; then cp -p $C/turnstile "$T/before" || no "the keys that are there could not be kept"; else : > "$T/before"; fi
  turning=yes                                    # until the service has the new ones, finish() puts back what was there
  write "$T/value"
  restart && has || exit 4
  turning=""
  echo "same turnstile $(keyed $C/turnstile)"
  cat "$T/keys"
  [ ! -s $C/turnstile ] || grep -q 'turnstile: good' "$T/keys" || exit 5 ;;

check)
  read -r NAME PLAY <<< "$(names)"; [ -n "$NAME" ] && [ -e $L/tv-video.mjs ] && [ -e $U ] || { echo "tv-video is not here"; exit 1; }
  say; check_keys; works ;;

remove)
  [ "${2:-all}" = all ] || no "remove, or remove all"
  mine || no "something here is not ours"
  ! there $E && ! there $V || fine
  keep
  if there $E || there $V; then
    rm -f $E $V
    nginx -t 2> "$T/nginx" || { echo "nginx -t FAILS without the vhost:"; tail -n 3 "$T/nginx" | cut -c1-200; exit 4; }
    systemctl reload nginx; echo "nginx: the page is gone, reloaded"
  fi
  program=yes
  off
  gone() { ! systemctl is-active -q tv-video.service && ! systemctl is-active -q tv-video.socket && ! pgrep -f "^/usr/bin/node .*$L/tv-video\.mjs" > /dev/null; }
  for i in $(seq 20); do gone && break; sleep 0.5; done
  gone || { echo "tv-video DOES NOT STOP"; exit 4; }
  rm -rf "${L:?}" "${W:?}"
  rm -f "${C:?}"/turnstile
  # from here on there is no way back, only to the end, whatever fails: of what it has counted there is no copy
  trap '' HUP INT PIPE TERM; set +e; changing=no
  forgotten; rm -f $P                            # that needs the units: so when something stays, they stay as well, and it can be done once more
  left=""; for f in {/run,/var/lib}{,/private}/tv-video $P; do ! there $f || left+=" $f"; done
  [ -n "$left" ] || rm -f $U $S
  systemctl daemon-reload; systemctl reset-failed $BOTH 2>/dev/null
  if [ "${2:-}" = all ]; then rm -f $K; rmdir $C 2>/dev/null; fi
  for f in $U $S $([ "${2:-}" != all ] || echo $K $C); do ! there $f || left+=" $f"; done
  [ -z "$(ls -A $U.d 2>/dev/null)" ] || echo "left, as it was not made here: what is in $U.d (your own settings, for example the relay). It counts again after the next installation"
  [ -z "$left" ] || { echo "COULD NOT BE TAKEN AWAY:$left. Do the same once more"; exit 4; }
  if [ "${2:-}" = all ]; then echo "removed, the secret as well"; else echo "removed; the secret stays ($([ -e $K ] && echo $K || echo there was none))"; fi
  exit 0 ;;

ready|install)
  [ $# -ge 3 ] || no "say the folder with the files and the name: $1 server nico.example.com"
  SRC=$2; NAME=$3; PLAY=""; NEW=""
  for x in "${@:4}"; do case "$x" in new) NEW=new ;; *) [ -z "$PLAY" ] || no "that is one name too many: $x"; PLAY=$x ;; esac; done
  for x in nginx curl openssl; do command -v $x > /dev/null || no "$x is missing"; done
  for f in tv-video.mjs tv-video.service tv-video.socket tv-video.conf tv-video-install.sh video/index.html video/notice/none.ts; do [ -s "$SRC/$f" ] || no "$f is missing in $SRC"; done
  only "$SRC/video" "$PAGE" || no "there is something in $SRC/video that does not belong to a page: $(find "$SRC/video" -mindepth 1 -printf '%y %P\n' | grep -Evx "$PAGE" | cut -c3- | head -n 3 | tr '\n' ' ')"
  for n in "$NAME" ${PLAY:+"$PLAY"}; do [[ $n =~ ^([a-z0-9]([a-z0-9-]*[a-z0-9])?\.)+[a-z][a-z0-9-]*[a-z0-9]$ ]] || no "that is no name: $n"; done
  [ "$NAME" != "$PLAY" ] || no "the two names are the same"
  /usr/bin/node -e 'const [a, b] = process.versions.node.split("."); process.exit(a > 20 || (a == 20 && b >= 19) ? 0 : 1)' 2>/dev/null || no "/usr/bin/node 20.19 or later is missing"
  CERT=""; for f in /etc/letsencrypt/live/{"$NAME","${NAME#*.}",*}/fullchain.pem; do ! covers "$f" || { CERT=$(basename "$(dirname "$f")"); break; }; done
  [ -n "$CERT" ] || no "there is no valid certificate for $NAME${PLAY:+ and $PLAY} in /etc/letsencrypt/live"
  mine || no "something in the places for it is not ours"
  good || ! there $K || no "$K is there, but it is no secret (64 hex digits)"
  read -r _ was <<< "$(names)"; [ -z "$was" ] || [ "$was" = "$PLAY" ] || no "here the players have the name $was, and that must not be forgotten: name it as well (or remove it all first)"
  systemctl -q is-active nginx || no "nginx is not running"
  fine
  [ -d $N/sites-enabled ] || no "there is no folder $N/sites-enabled. Debian's own nginx has it, the one of nginx.org does not"
  p=$(others); ! grep -q '^taken' <<< "$p" || no "another vhost has the name: $(sed -n 's/^taken //p' <<< "$p" | tr '\n' ' ')"

  mkdir -p "$T/new"; cp -r "$SRC/video" "$T/new/www"
  for f in tv-video.mjs tv-video.service tv-video.socket tv-video.conf tv-video-install.sh; do tr -d '\r' < "$SRC/$f" > "$T/new/$f"; done
  sed -i "s|@NAME@|$NAME|; s|@MEDIA@|${PLAY:+https://$PLAY}|" "$T/new/tv-video.service"
  if [ -n "$PLAY" ]; then marks='/^#1 /d; s/^#2 ?//'; else marks='/^#2/d; s/^#1 //'; fi                          # the lines for one name, and for two
  sed -i -E "$marks; s/@NAMES@/$NAME${PLAY:+ $PLAY}/; s/@NAME@/$NAME/g; s/@PLAY@/$PLAY/g; s/@CERT@/$CERT/g" "$T/new/tv-video.conf"
  ! grep -qx sized <<< "$p" || sed -i '/^server_names_hash_bucket_size/d' "$T/new/tv-video.conf"
  /usr/bin/node --check "$T/new/tv-video.mjs" || no "tv-video.mjs does not compile here"
  trial || { tail -n 3 "$T/nginx" | cut -c1-200; no "the new vhost could not be tried, or nginx does not take it"; }
  grep -qx read "$T/facts" || no "nginx does not read $N/sites-enabled: its nginx.conf has to include it, as Debian's does"
  u=$(sed -n 's/^user //p' "$T/facts" | head -n 1); id -nG "${u:-nobody}" 2>/dev/null | grep -qw www-data || no "nginx runs as ${u:-nobody}, who is not in the group www-data, so it cannot reach $P"
  if [ "$1" = ready ]; then echo "ready: node $(/usr/bin/node --version), $([ -e $L ] && echo 'another version is here' || echo 'nothing of it is here yet'), secret $(good && sha256sum < $K | cut -c1-64 || echo none)"; ! good || echo "  (that is the SHA-256 of the secret, not the secret itself)"; exit 0; fi
  if ! good; then
    [ -n "$NEW" ] || no "there is no secret here: say new as well. Or, when another server has this service already, its secret has to come here first (take-secret)"
    (umask 077; openssl rand -hex 32 > "$T/secret"); sound "$T/secret" || no "openssl gave no secret"
    made=yes; there $C || folder=yes
    install -d -o root -g root -m 700 $C; install -o root -g root -m 600 "$T/secret" $K
    echo "secret: new. A world needs the list of addresses that comes from it (tv-video.mjs world)"
  fi

  keep
  program=yes
  install -d -o root -g root -m 755 $L $W
  install -o root -g root -m 644 "$T/new/tv-video.mjs" $L/.new; mv -f $L/.new $L/tv-video.mjs
  install -o root -g root -m 755 "$T/new/tv-video-install.sh" $L/.new; mv -f $L/.new $L/install.sh
  way=""; cmp -s "$T/new/tv-video.socket" $S || way=new
  install -o root -g root -m 644 "$T/new/tv-video.service" $U
  install -o root -g root -m 644 "$T/new/tv-video.socket" $S
  X=$(mktemp -d "$W.XXXXXX"); cp -r "$T/new/www" "$X/new"; chown -R root:root "$X/new"; chmod -R u=rwX,go=rX "$X/new"; mv $W "$X/old"; mv "$X/new" $W; rm -rf "${X:?}"; X=""
  systemctl daemon-reload; systemctl enable --quiet $BOTH; systemctl reset-failed $BOTH 2>/dev/null || true
  since=$(date '+%F %T')
  if ! restart $way; then                        # with Restart=always a version that falls over can look alive for a moment: so it looks twice
    echo "tv-video DOES NOT START; the end of its log:"; journalctl -u tv-video.service --since "$since" --no-pager -o cat | tail -n 12 | cut -c1-200; exit 4
  fi
  install -o root -g root -m 644 "$T/new/tv-video.conf" $V; ln -sfn ../sites-available/tv-video.conf $E
  nginx -t 2> "$T/nginx" || { echo "nginx -t FAILS with the new vhost:"; tail -n 5 "$T/nginx" | cut -c1-200; exit 4; }
  ! twice || { echo "the name is there twice"; exit 4; }
  systemctl reload nginx; sleep 1
  works new || exit 4
  changing=no; made=no
  echo "tv-video: installed"
  say ;;

*) echo "tv-video-install.sh ready <folder> <name> [<name 2>] | install <folder> <name> [<name 2>] [new] | secret | take-secret | turnstile | check | remove [all]" >&2; exit 2 ;;
esac
