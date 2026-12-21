# Translation glossary

The terms the translations use, so that a fix or a new text says the same thing as the rest. The
interface (`apps/web/lib/i18n/messages/{lang}.ts`), the lessons and the tasks (`{lang}.json`) follow
it. All six languages are first drafts and show as "beta" in the language menu (`BETA_LANGS` in
`apps/web/lib/i18n/locales.ts`) until a native speaker who knows Vim has played through them.

## Style

- Informal address everywhere: *du*, *tú*, *tu*, *tu*, *ty*, *você*. Imperative in prompts.
- Spanish is neutral (no *vosotros*, *computadora*/*archivo*); Portuguese is Brazilian.
- Polish avoids the second-person past tense, which shows the player's gender
  (*Rozwiązane: 3 z 10*, not *Rozwiązałeś…*).
- Vim notation stays in backticks exactly as in English (the tests check it), and so does the text
  in the editor: prompts quote `old`, `cat`, `DROP` untranslated, because every player gets the same
  text.
- Mode names on the status line stay as Vim shows them (`-- NORMAL --`, `INSERT`); in prose the
  mode is translated ("tryb wstawiania").
- Button names quoted in a text match the button: *Sprawdź*, *Prüfen*, *Vérifier*, *Comprobar*,
  *Verifica*, *Verificar*.

## Terms

| EN | de | es | fr | it | pl | pt |
|---|---|---|---|---|---|---|
| Normal / Insert mode | Normalmodus / Einfügemodus | modo normal / de inserción | mode normal / insertion | modalità normale / inserimento | tryb normalny / wstawiania | modo normal / de inserção |
| visual / block selection | visuelle Auswahl / Blockauswahl | selección visual / de bloque | sélection visuelle / en bloc | selezione visuale / a blocco | zaznaczenie wizualne / blokowe | seleção visual / em bloco |
| yank (copy) / put | kopieren / einfügen | copiar / pegar | copier / coller | copiare / incollare | skopiować / wkleić | copiar / colar |
| register / unnamed / black hole | Register / unbenannt / Schwarzes Loch | registro / sin nombre / agujero negro | registre / sans nom / trou noir | registro / senza nome / buco nero | rejestr / nienazwany / czarna dziura | registrador / sem nome / buraco negro |
| mark | Marke | marca | marque | segno | znacznik | marca |
| text object | Textobjekt | objeto de texto | objet textuel | oggetto testuale | obiekt tekstowy | objeto de texto |
| record (a line of data) | Datensatz | entrada | enregistrement | record | rekord | registro |
| match (search) | Treffer | coincidencia | occurrence | corrispondenza | dopasowanie | ocorrência |
| pattern | Muster | patrón | motif | modello | wzorzec | padrão |
| range | Bereich | rango | plage | intervallo | zakres | intervalo |
| indent | einrücken | sangrar | indenter | indentare | wcinać | indentar |
| undo / redo | rückgängig / wiederherstellen | deshacer / rehacer | annuler / rétablir | annulla / ripristina | cofnąć / ponowić | desfazer / refazer |
| judge (server) | Schiedsrichter | juez | arbitre | giudice | sędzia | juiz |
| task / lesson / exercise | Aufgabe / Lektion / Übung | tarea / lección / ejercicio | tâche / leçon / exercice | prova / lezione / esercizio | zadanie / lekcja / ćwiczenie | tarefa / lição / exercício |
| solve (n.) | Lösung | solución | réussite | soluzione | rozwiązanie | solução |
| daily challenge / set | tägliche Challenge / Set | reto diario / serie | défi du jour / série | sfida del giorno / serie | wyzwanie dnia / zestaw | desafio diário / série |
| room / match / round | Raum / Match / Runde | sala / partida / ronda | salon / partie / manche | stanza / partita / round | pokój / mecz / runda | sala / partida / rodada |
| leaderboard / league points | Bestenliste / Ligapunkte | clasificación / puntos de liga | classement / points de ligue | classifica / punti lega | ranking / punkty ligowe | ranking / pontos de liga |
| Check / Hint / Start over / Skip | Prüfen / Tipp / Neu starten / Überspringen | Comprobar / Pista / Empezar de nuevo / Saltar | Vérifier / Indice / Recommencer / Passer | Verifica / Suggerimento / Ricomincia / Salta | Sprawdź / Podpowiedź / Od nowa / Pomiń | Verificar / Dica / Recomeçar / Pular |

In Italian *task* and *exercise* would both be *esercizio*: a lesson's practice is *esercizi*, every
other task is a *prova*.

## Keyboards

The lesson *Marks and jumps* tells German, French, Spanish and Brazilian players how to type the
backtick, which is a dead key on their layouts: the dead key, then Space, then the mark's letter.
The Italian layout has no backtick key at all; its lesson says nothing about it yet.
