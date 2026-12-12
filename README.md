# Calendari Serie A — server per i link dei portachiavi NFC

Questo è il piccolo server dei **calendari di Serie A**: un solo server,
**5 squadre**, ognuna con la sua pagina e il suo link:

| Squadra  | Indirizzo                 | Prossima partita (12 dic 2026) |
|----------|---------------------------|--------------------------------|
| Inter    | `/inter`                  | Inter–Torino, dom 13 dic ore 15:00 |
| Roma     | `/roma`                   | Lazio–Roma, dom 13 dic ore 12:30 |
| Milan    | `/milan`                  | Napoli–Milan, dom 13 dic ore 20:45 |
| Juventus | `/juventus`               | Juventus–Monza, lun 14 dic ore 20:45 |
| Napoli   | `/napoli`                 | Napoli–Milan, dom 13 dic ore 20:45 |

Chi apre il link vede le prossime partite della squadra, i risultati già
giocati e la classifica di Serie A, **aggiornati da soli a ogni apertura**.

La pagina iniziale (`/`) elenca le 5 squadre con la prossima partita di
ognuna. Ogni pagina ha il logo, i colori e le scritte della sua squadra,
la riga «In TV» per ogni partita, il conto alla rovescia della prossima
partita, i filtri per competizione e casa/trasferta e il download del
calendario in formato `.ics`.

È fatto apposta per i link unici da mettere sui portachiavi NFC: un solo
indirizzo per squadra, uguale per tutti, e il calendario si aggiorna da
solo.

## Cosa c'è dentro

- `server.js` — il server, un solo file, Node.js senza dipendenze strane.
  Serve le pagine e gli indirizzi `/api/<squadra>/calendar` con i dati.
- `data-<squadra>.json` — i dati salvati al **12 dicembre 2026** per ogni
  squadra, presi dai calendari già verificati in quella data:
  - **Inter:** 28 partite future, 21 risultati, classifica 20 squadre.
  - **Roma:** 27 partite future, 20 risultati, classifica 20 squadre.
  - **Milan:** 27 partite future, 20 risultati, classifica 20 squadre.
  - **Juventus:** 27 partite future, 21 risultati, classifica 20 squadre.
  - **Napoli:** 27 partite future, 20 risultati, classifica 20 squadre.
  Se la fonte online non risponde, la pagina mostra questi dati con la
  data dell'ultimo aggiornamento, senza mai mostrare errori a chi la apre.
- `public/` — i loghi delle 5 squadre e i loghi TV.
- `package.json` — dice a Render come avviare il server.
- `render.yaml` — la configurazione per il deploy su Render (piano free).

## Come funziona l'aggiornamento

A ogni apertura il server controlla la fonte sportiva (ESPN, con conferma
TheSportsDB per la prossima partita) e aggiorna partite, risultati e
classifica. Controlla al massimo una volta all'ora per squadra, così non
sovraccarica la fonte. La classifica è la stessa per tutte le squadre
(con la propria evidenziata) ed è ricalcolata dai risultati reali.

Regole oneste, scritte nel codice:

- Gli orari segnaposto di ESPN (spesso le 21:00) vengono ignorati: la
  partita resta **"Orario da confermare"**.
- Per la Serie A gli orari sono confermati solo fino al 31 gennaio 2027;
  da febbraio in poi la Lega non li ha ancora fissati.
- Date, orari ed emittenti non si inventano mai.
- Se un controllo online trova meno dati di quelli salvati, viene
  scartato e restano i dati salvati: un controllo riuscito non deve mai
  impoverire il calendario.

Emittenti mostrate: DAZN per la Serie A (DAZN + Sky Sport solo per il
derby Inter–Milan del 14 febbraio 2027), Sky Sport per Champions League
ed Europa League, Mediaset per Coppa Italia e Supercoppa. Il logo Prime
Video è pronto ma al momento nessuna partita è assegnata a Prime Video.

Coppe europee 2026/27: Inter, Roma e Napoli in Champions League; Milan
e Juventus in Europa League. La Supercoppa italiana c'è solo per l'Inter
(finale del 22 dicembre 2026 contro la Lazio).

## Metterlo online gratis su Render

Serve un account gratuito su [render.com](https://render.com) e una copia
di questi file su GitHub (basta un repository pubblico o privato).

1. Vai su [render.com](https://render.com) e crea l'account gratuito
   (puoi entrare con GitHub).
2. Su GitHub crea un nuovo repository, per esempio `calendari-serie-a`,
   e carica dentro questi file (`server.js`, `package.json`,
   `data-*.json`, cartella `public/`, `render.yaml`, `README.md`).
3. Su Render premi **New +** → **Web Service** e scegli il repository.
4. Lascia tutto come propone Render (il file `render.yaml` imposta già
   piano **Free**, comando di avvio `node server.js` e controllo di salute
   su `/salute`). Premi **Deploy**.
5. Dopo un paio di minuti Render ti dà l'indirizzo, tipo:

   `https://calendari-serie-a.onrender.com`

   I link da mettere sui portachiavi sono quelli, uno per squadra:

   - `https://calendari-serie-a.onrender.com/inter`
   - `https://calendari-serie-a.onrender.com/roma`
   - `https://calendari-serie-a.onrender.com/milan`
   - `https://calendari-serie-a.onrender.com/juventus`
   - `https://calendari-serie-a.onrender.com/napoli`

   Sono sempre gli stessi, non cambiano quando aggiorni i dati.

## Il piano gratuito: cosa aspettarsi

- **Costa zero.** Non serve nessuna carta di credito per il piano Free.
- Se nessuno apre le pagine per circa 15 minuti, il server si addormenta:
  la prima apertura dopo la pausa impiega **un paio di secondi in più**,
  poi torna veloce. È normale, ed è quello che va bene per i portachiavi.
- Se un giorno vuoi che sia sempre sveglio e veloce, su Render si può
  passare a un piano a pagamento (pochi euro al mese), ma non è
  obbligatorio per iniziare.

## Provare il server sul proprio computer

Serve solo Node.js (versione 18 o più nuova):

```bash
node server.js
```

Poi apri nel browser `http://localhost:3000` (pagina con le 5 squadre)
oppure `http://localhost:3000/inter`, `/roma`, `/milan`, `/juventus`,
`/napoli`. Altri indirizzi utili:

- `http://localhost:3000/api/inter/calendar` — i dati dell'Inter in JSON
  (stesso schema per `/api/roma/calendar` e le altre squadre)
- `http://localhost:3000/api/inter/calendar.ics` — il file da importare
  nel calendario del telefono
- `http://localhost:3000/salute` — dice se il server è acceso

## Aggiornare i dati salvati (se serve)

I dati in `data-<squadra>.json` sono quelli del 12 dicembre 2026. Il
server li aggiorna da solo a ogni apertura quando la fonte risponde,
quindi di solito non serve toccare niente.

Se un giorno vuoi correggere un dato a mano:

1. Apri `data-<squadra>.json`, cambia il dato e aggiorna `updatedLabel`
   (per esempio "20 dicembre 2026").
2. Carica il file su GitHub: Render vede la modifica e riavvia il server
   da solo, con i link sempre uguali.

## Niente chiavi, niente segreti

Il server non usa nessuna chiave e non chiede password: legge solo dati
sportivi pubblici (ESPN e TheSportsDB). Non mettere mai password o chiavi
in questi file.

## Nota

Calendari non ufficiali, fatti dai tifosi per i tifosi. Loghi e nomi
delle squadre e delle emittenti restano dei rispettivi proprietari.
