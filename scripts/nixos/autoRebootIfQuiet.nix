# autoRebootIfQuiet.nix — riavvio non presidiato, ma solo a sito quieto
#
# ESEMPIO DA RIVEDERE, non un modulo da importare alla cieca: adatta il blocco
# `let` qui sotto alla tua installazione e leggi i commenti prima di attivarlo.
# Come il generatore HTTPS di questa cartella, non installa nulla da sé.
#
# ─────────────────────────────────────────────────────────────────────────────
# A CHE SERVE
#
# `system.autoUpgrade` con `operation = "boot"` costruisce la nuova generazione e
# la imposta come default di boot, ma NON attiva nulla a caldo: l'aggiornamento
# resta pendente fino al prossimo riavvio. Questo file fa il riavvio — da solo,
# di notte, e SOLO quando nessuno sta usando il sito.
#
# Chi risponde alla domanda « si può? » è il plugin `idleWatch` di ital8cms, via
# il socket UNIX del suo control plane. Il plugin misura e giudica; la politica
# (quando chiedere, se riavviare, con quale privilegio, in quale finestra) è
# tutta qui, in systemd, dove ha il privilegio di root.
#
# TRE CODICI D'USCITA di `ital8cms-cli idle`, e la differenza fra il secondo e il
# terzo è la parte da capire:
#
#   0  via libera        sito quieto, niente in volo, nessun lavoro interno
#   1  rinvia            un veto è scattato; il motivo va nel journal
#   3  nessuno risponde  → e qui si guarda PERCHÉ, vedi il wrapper
#
# ─────────────────────────────────────────────────────────────────────────────
# DUE UNITÀ, e perché non una
#
#   ital8cms-reboot-if-quiet      ogni 5 minuti nella finestra: chiede e, se
#                                 può, riavvia. NON manda mail.
#   ital8cms-reboot-deferred-mail una volta alle 06:05: se la generazione è
#                                 ANCORA pendente, manda UNA mail.
#
# Se il tentativo mandasse la posta, un tentativo ogni 5 minuti per quattro ore
# produrrebbe 48 mail in una notte. Separandole, il massimo è una — e l'unità
# della posta non ha bisogno di sapere quanti tentativi sono stati fatti.
#
# NESSUNO STATO DA PERSISTERE: « da quante notti sto rinviando » è l'età della
# generazione in attesa, cioè `stat -c %Y /nix/var/nix/profiles/system`.

{ config, pkgs, lib, ... }:

let
  # ── DA ADATTARE ─────────────────────────────────────────────────────────────
  # Cartella del progetto: /srv/<sito> è la forma raccomandata
  # (docs/EXPLAIN-https.it.md → "Prima di scegliere" → Scelta 2).
  installDir = "/srv/example.com";
  socketPath = "${installDir}/ital8cms.sock";
  destinatario = "italopaesano@gmail.com";

  # Finestra dei tentativi: ogni 5 minuti dalle 02:00 alle 05:55.
  #
  # Volutamente LARGA e non 02:00–04:00. Su aarch64 `nixos-rebuild boot
  # --upgrade` a volte compila: se la build finisce alle 03:50 restano dieci
  # minuti di finestra, e se finisce alle 04:10 la notte è perduta ANCHE se il
  # sito era deserto dalle due. I tentativi in più costano zero, perché la
  # condizione « generazione pendente » è falsa finché la build non è atterrata.
  finestraTentativi = "*-*-* 02..05:00/5:00";
  oraDellaPosta = "*-*-* 06:05:00";
  # ────────────────────────────────────────────────────────────────────────────

  # `--socket` ASSOLUTO, e non è un vezzo: il client risolve `--config` a partire
  # dalla CWD e il socket a partire dalla cartella del config. Da un'unità
  # systemd la CWD è `/`, quindi senza `--socket` il client esce con « config non
  # trovato ». Passando il socket si salta del tutto la lettura del config, e
  # root non ha bisogno di leggere file dell'utente che esegue il CMS.
  cli = "${pkgs.nodejs}/bin/node ${installDir}/bin/ital8cms-cli.js --socket ${socketPath}";

  # « C'è una generazione costruita e non ancora avviata? »
  #
  # Stesso confronto già usato nel postStop di auto-update-mail.nix. Serve come
  # guardia su ENTRAMBE le unità: fa sì che i tentativi siano a vuoto finché non
  # c'è niente da attivare, e che la mail parta solo se il rinvio è reale.
  generazionePendente = pkgs.writeShellScript "ital8cms-generazione-pendente" ''
    BOOTED="$(${pkgs.coreutils}/bin/readlink -f /run/current-system)"
    BUILT="$(${pkgs.coreutils}/bin/readlink -f /nix/var/nix/profiles/system)"
    [ "$BOOTED" != "$BUILT" ]
  '';

  tentativo = pkgs.writeShellScript "ital8cms-reboot-attempt" ''
    set -u

    RISPOSTA="$(${cli} --json idle 2>&1)"; RC=$?
    MOTIVO="$(printf '%s' "$RISPOSTA" \
      | ${pkgs.jq}/bin/jq -r '.data.reason // .error // "sconosciuto"' 2>/dev/null \
      || echo sconosciuto)"

    # Tutto finisce nel journal: è la sola traccia di perché quella notte si è
    # riavviato (o non si è riavviato), e la si legge con
    #   journalctl -u ital8cms-reboot-if-quiet.service
    echo "ital8cms idle → exit $RC ($MOTIVO)"
    echo "$RISPOSTA"

    case "$RC" in
      0)
        echo "via libera: riavvio per attivare la generazione pendente"
        exec ${pkgs.systemd}/bin/systemctl reboot
        ;;
      1)
        # Rinvio: esito NORMALE, non un fallimento dell'unità.
        exit 0
        ;;
      3)
        # « Nessuno ha risposto » copre due situazioni OPPOSTE, e trattarle allo
        # stesso modo è un errore:
        #
        #   • not_running / connection_refused → ital8cms NON è in esecuzione.
        #     Non ci sono visitatori da disturbare, quindi il riavvio è gratuito.
        #     Anzi: rinviare creerebbe un anello cattivo — il CMS è rotto, quindi
        #     non si riavvia, quindi l'aggiornamento che forse lo ripara non si
        #     attiva mai.
        #
        #   • plugin_unavailable / timeout / permission_denied → il CMS è VIVO e
        #     sta servendo, ma non sa (o non fa in tempo a) rispondere. Qui un
        #     riavvio taglierebbe visite reali: NON si riavvia. La mail delle
        #     06:05 dirà che il verdetto non era ottenibile.
        case "$MOTIVO" in
          not_running|connection_refused)
            echo "ital8cms non è in esecuzione: nessuno da disturbare, riavvio"
            exec ${pkgs.systemd}/bin/systemctl reboot
            ;;
          *)
            echo "ital8cms è vivo ma non ha dato un verdetto ($MOTIVO): NON riavvio"
            exit 0
            ;;
        esac
        ;;
      *)
        # Esito che non si capisce: non si riavvia. È la direzione prudente.
        echo "risposta inattesa (exit $RC): non riavvio"
        exit 0
        ;;
    esac
  '';

  postaDelRinvio = pkgs.writeShellScript "ital8cms-reboot-deferred-mail" ''
    set -u

    RISPOSTA="$(${cli} --json idle 2>&1)" || true
    MOTIVO="$(printf '%s' "$RISPOSTA" \
      | ${pkgs.jq}/bin/jq -r '.data.reason // .error // "sconosciuto"' 2>/dev/null \
      || echo sconosciuto)"
    LEGGIBILE="$(${cli} idle 2>&1)" || true

    # L'età del rinvio è l'età della generazione in attesa: nessun contatore da
    # tenere, né lato NixOS né lato CMS, e il numero è corretto anche se la
    # macchina è stata spenta o il CMS riavviato.
    COSTRUITA="$(${pkgs.coreutils}/bin/stat -c %Y /nix/var/nix/profiles/system)"
    ADESSO="$(${pkgs.coreutils}/bin/date +%s)"
    GIORNI=$(( ( ADESSO - COSTRUITA ) / 86400 ))

    {
      printf 'From: ${destinatario}\n'
      printf 'To: ${destinatario}\n'
      printf 'Subject: [NixOS] Riavvio rinviato su ${config.networking.hostName} (%s giorni)\n' "$GIORNI"
      printf 'Content-Type: text/plain; charset=utf-8\n'
      printf '\n'
      printf 'Host: ${config.networking.hostName}\n'
      printf 'Data: %s\n\n' "$(${pkgs.coreutils}/bin/date '+%Y-%m-%d %H:%M:%S')"
      printf 'Una generazione NixOS è pronta al boot da %s giorni e non è ancora stata\n' "$GIORNI"
      printf 'attivata: ogni tentativo di riavvio di questa notte è stato rinviato.\n\n'
      printf 'Verdetto di ital8cms in questo momento (%s):\n' "$MOTIVO"
      printf '%s\n\n' "$LEGGIBILE"
      printf 'Risposta completa:\n%s\n\n' "$RISPOSTA"
      printf -- '--\n'
      printf 'Storia dei tentativi:  journalctl -u ital8cms-reboot-if-quiet.service --since yesterday\n'
      printf 'Chiedere a mano:       ital8cms-cli idle\n'
      printf 'Riavviare comunque:    systemctl reboot\n'
      printf 'Attivare senza riavvio (NON tocca kernel/initrd):\n'
      printf '  /nix/var/nix/profiles/system/bin/switch-to-configuration switch\n'
    } | ${config.security.wrapperDir}/sendmail -t
  '';
in
{
  # ── Il tentativo ────────────────────────────────────────────────────────────
  systemd.services.ital8cms-reboot-if-quiet = {
    description = "Riavvia per attivare un aggiornamento NixOS, ma solo a sito quieto";
    serviceConfig = {
      Type = "oneshot";
      # Tutte le ExecCondition devono passare. Un fallimento SALTA l'unità senza
      # marcarla `failed`: niente unità rossa in `systemctl status`, niente mail
      # di errore per una notte in cui semplicemente non c'era nulla da fare.
      ExecCondition = [
        "${generazionePendente}"
        # Non riavviare mentre la build sta ancora girando: si perderebbe il
        # lavoro e si ripartirebbe comunque sulla generazione vecchia.
        "${pkgs.bash}/bin/sh -c '! ${pkgs.systemd}/bin/systemctl is-active --quiet nixos-upgrade.service'"
      ];
      ExecStart = "${tentativo}";
    };
  };

  systemd.timers.ital8cms-reboot-if-quiet = {
    description = "Finestra dei tentativi di riavvio a sito quieto";
    wantedBy = [ "timers.target" ];
    timerConfig = {
      OnCalendar = finestraTentativi;
      AccuracySec = "30s";
      Persistent = false;
    };
  };

  # ── La posta del mattino ────────────────────────────────────────────────────
  systemd.services.ital8cms-reboot-deferred-mail = {
    description = "Avvisa che il riavvio è stato rinviato e una generazione resta pendente";
    serviceConfig = {
      Type = "oneshot";
      ExecCondition = [ "${generazionePendente}" ];
      ExecStart = "${postaDelRinvio}";
    };
  };

  systemd.timers.ital8cms-reboot-deferred-mail = {
    description = "Verdetto del mattino sul riavvio rinviato";
    wantedBy = [ "timers.target" ];
    timerConfig = {
      OnCalendar = oraDellaPosta;
      AccuracySec = "1m";
      Persistent = false;
    };
  };

  # ── Opzionale, se le build sono lunghe ──────────────────────────────────────
  #
  # Aggancia il primo tentativo alla FINE della build invece di aspettare il
  # prossimo scatto del timer. Da aggiungere al proprio blocco autoUpgrade:
  #
  #   systemd.services.nixos-upgrade.onSuccess = [ "ital8cms-reboot-if-quiet.service" ];
  #
  # Non è attivo qui per non toccare un'unità che appartiene al tuo
  # auto-update-mail.nix.
}
