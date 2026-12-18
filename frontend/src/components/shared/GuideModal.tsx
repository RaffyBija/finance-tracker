import { useState } from 'react';
import { ChevronDown } from 'lucide-react';
import BaseModal from '../layout/ModalBase';

interface Section {
  title: string;
  emoji: string;
  content: React.ReactNode;
}

const SECTIONS: Section[] = [
  {
    title: 'Conti e Carte di credito',
    emoji: '🏦',
    content: (
      <>
        <p>Vai su <strong>Conti</strong> (nella barra principale, anche nella barra in basso su mobile) per aggiungere conti bancari e carte di credito (fino a 3 sul piano gratuito, 10 sul piano Pro).</p>
        <p>La pagina principale elenca i tuoi <strong>conti bancari</strong>; un conto con una carta collegata mostra una piccola icona <strong>💳</strong>. Le carte non associate ad alcun conto compaiono in una sezione <strong>Carte di credito</strong> a parte. <strong>Tocca un conto</strong> per aprire la sua pagina dedicata: saldo, entrate/uscite del mese, proiezione di fine mese, ultime transazioni e le carte collegate.</p>
        <p>Per ogni conto bancario scegli l'<strong>uso del conto</strong>: <strong>Entrate e addebiti</strong> (riceve lo stipendio e paga bollette, rate e carte; è l'impostazione iniziale), <strong>Spese quotidiane</strong> (il conto o i contanti con cui spendi ogni giorno), <strong>Risparmio</strong> (soldi messi da parte) o <strong>Cointestato</strong> (conto in comune: saldo, entrate e spese non sono tuoi e restano fuori da liquidità, stime e budget personali; conta solo quanto ci versi con i giroconti, che compare come «Conti cointestati»). Per seguire la spesa di casa crea un budget scegliendo il conto cointestato in «Spese di». Le carte seguono il conto collegato. Se hai almeno un conto per le spese quotidiane, <strong>«Puoi spendere»</strong> conta solo quelli; quello che resta sui conti di addebito diventa il tuo <strong>margine</strong>, e i risparmi non vengono mai contati.</p>
        <p>Ogni movimento appartiene a un <strong>conto</strong>. Eliminando un conto che ha già dei movimenti, il conto viene <strong>archiviato</strong>: sparisce da liste e selettori ma lo <strong>storico</strong> delle sue transazioni resta (patrimonio e statistiche non cambiano), e le <strong>scadenze future</strong> e le carte collegate passano al <strong>conto principale</strong>. Prima va portato il saldo a zero, ad esempio con un trasferimento.</p>
        <p>Per le <strong>carte di credito</strong>: imposta il limite, il <strong>giorno di chiusura</strong> del ciclo, il giorno di addebito e il conto collegato. Al giorno di chiusura l'app chiude il ciclo (le spese diventano un addebito pianificato) e ne apre uno nuovo; al giorno di addebito ti avvisa di registrare il pagamento.</p>
        <p>Il limite può essere <strong>mensile</strong> (plafond classico) o <strong>settimanale</strong>, da lunedì a domenica, come la ConadCard: in quel caso la barra di utilizzo mostra quanto hai speso questa settimana, mentre l'addebito sul conto resta mensile.</p>
        <p>Tocca una carta (dalla pagina del conto o dalla sezione Carte) per la sua <strong>pagina dedicata</strong>: debito attuale, utilizzo del limite, prossimo addebito, ultime transazioni e lo <strong>Storico cicli</strong> direttamente in pagina. La chiusura del ciclo e l'avviso di pagamento sono <strong>automatici</strong> (al giorno di chiusura e al giorno di addebito).</p>
        <p>Ogni spesa appartiene al <strong>ciclo della sua data</strong>: se inserisci o modifichi una transazione vecchia, finisce nel ciclo giusto. Se quel ciclo era già stato pagato, la differenza viene riportata come <strong>conguaglio</strong> nel ciclo corrente.</p>
        <p>Gli addebiti di saldo carta usano una categoria <strong>«Pagamento Carta»</strong> gestita dal sistema (visibile tra le Categorie con l'etichetta <em>Sistema</em>, non modificabile): così sono sempre tracciabili e vengono esclusi dalle medie delle proposte di budget, per non gonfiare i tuoi consumi reali.</p>
        <p>La <strong>Liquidità</strong> (somma dei conti bancari) è il denaro realmente disponibile; il debito delle carte è la tua <strong>esposizione</strong>, ancora da addebitare. La Dashboard mostra solo la liquidità perché quei fondi sono effettivamente tuoi — l'impatto futuro della CC è già visibile nella card Proiezione.</p>
      </>
    ),
  },
  {
    title: 'Transazioni',
    emoji: '💸',
    content: (
      <>
        <p>Registra ogni entrata e uscita con <strong>tipo</strong> (Entrata/Uscita), <strong>importo</strong>, <strong>categoria</strong>, <strong>data</strong> e <strong>conto</strong>.</p>
        <p>Per un'uscita che copre più voci (es. al bar: <strong>caffè + sigarette</strong>) tocca <strong>«Dividi su più categorie»</strong>: ripartisci l'importo su più righe, ciascuna con la sua categoria. Resta un unico movimento, ma ogni parte conta nella categoria e nel budget giusti.</p>
        <p>Nella lista Transazioni puoi <strong>filtrare per conto</strong> usando le pill in cima, oppure per tipo, periodo e testo libero.</p>
        <p>Con due o più conti bancari, il pulsante <strong>Trasferisci</strong> (in cima alla pagina o nel dettaglio di un conto) sposta denaro da un conto all'altro: appare come un'unica riga <strong>⇄ Trasferimento</strong> e non viene conteggiato tra entrate e uscite, perché è solo uno spostamento interno.</p>
      </>
    ),
  },
  {
    title: 'Categorie',
    emoji: '🏷️',
    content: (
      <>
        <p>Le categorie hanno due livelli: le <strong>macro-categorie</strong> (es. Casa, Trasporti, Ristoranti e bar) e le loro <strong>sotto-categorie</strong> (es. Bollette, Carburante, Bar e caffè). Un movimento può stare su una sotto-categoria o direttamente sulla macro. Chi si registra trova già un set di <strong>categorie predefinite</strong>, uguale per tutti, da rinominare, spostare o archiviare liberamente.</p>
        <p>La pagina <strong>Categorie</strong> mostra l'albero per Uscite ed Entrate, con la <strong>spesa del periodo in corso</strong> rispetto alla media, il <strong>budget</strong> se c'è e quanti movimenti usano ciascuna categoria. Dal menu di ogni riga puoi <strong>modificarla</strong> (anche spostarla sotto un'altra macro), aggiungere una sotto-categoria, <strong>riordinarla</strong>, <strong>unirla</strong> a un'altra, <strong>archiviarla</strong> (sparisce dalle scelte, lo storico resta; si ripristina dalla sezione in fondo) o <strong>eliminarla</strong>: se è in uso scegli dove spostare movimenti, scadenze e budget, così niente resta senza categoria.</p>
        <p>Sulle macro di uscita puoi indicare la <strong>natura</strong>: <strong>essenziale</strong> (casa, spesa, salute) o <strong>discrezionale</strong> (svago, ristoranti). L'Analisi mostra quanto spendi per ciascuna e le proposte di budget tagliano solo il discrezionale.</p>
        <p>Hai categorie create prima delle macro? Usa <strong>«Organizza»</strong>: l'app propone sotto quale macro mettere ciascuna in base al nome, tu confermi, e puoi aggiungere le predefinite mancanti. Nei form la categoria si sceglie con un selettore con <strong>ricerca</strong>, le <strong>recenti</strong> in cima e la possibilità di <strong>crearne una al volo</strong>.</p>
        <p>Nel modulo di una categoria, oltre alle icone proposte, puoi usare una <strong>emoji personalizzata</strong>: tocca <strong>«＋ Personalizzata»</strong>, apri la tastiera emoji del dispositivo e inserisci una sola emoji.</p>
        <p>Un <strong>budget su una macro</strong> conta anche le sue sotto-categorie; il grafico <strong>Spese per categoria</strong> in dashboard e la scheda Categorie dell'Analisi ragionano per macro, con la possibilità di scendere nel dettaglio.</p>
      </>
    ),
  },
  {
    title: 'Budget',
    emoji: '🎯',
    content: (
      <>
        <p>Un budget è un <strong>tetto sulla spesa variabile</strong> di una categoria (o di tutte le spese): spesa, svago, trasporti. <strong>Ricorrenti, pianificate e rate sono impegni fissi</strong> e non entrano nel conteggio: sulla card, se ci sono, li vedi come nota <em>«Impegni fissi non conteggiati»</em>. Scegli importo e periodo (settimanale, mensile, annuale o <strong>periodo di paga</strong>, da uno stipendio al successivo). Se non indichi «Attivo da», il budget parte dall'inizio del periodo corrente.</p>
        <p>Il budget si <strong>azzera automaticamente</strong> a ogni periodo: non devi spostare nessuna data. La barra mostra quanto hai speso; la <strong>tacca</strong> indica a che punto è il periodo e, se la spesa è già avviata, la card stima dove arriverai <em>«al ritmo attuale»</em>. Tocca una card per aprire il <strong>dettaglio con lo storico</strong>: budget contro spesa reale dei periodi passati, media, aderenza e sforamenti.</p>
        <p>Puoi attivare il <strong>riporto a fine periodo</strong>: con <strong>«Solo avanzo»</strong> ciò che non spendi si somma al periodo successivo; con <strong>«Avanzo e sforamento»</strong> si riporta anche il debito, riducendo il budget se hai speso troppo. La card mostra <em>«+€X dal periodo scorso»</em> e la barra tiene conto del budget effettivo.</p>
        <p>I budget non bloccano le spese: ti informano in tempo reale quando ti avvicini al limite. La lista è divisa in <strong>Attivi</strong>, <strong>Dal prossimo periodo</strong> (partono più avanti) e <strong>Scaduti</strong> (chiusa di default). Un budget senza categoria è un <strong>tetto complessivo</strong> e non rientra nella somma del piano.</p>
        <p>In cima alla pagina il box <strong>«Piano del periodo»</strong> mostra, per il periodo di paga (o il mese, se non l'hai impostato), quanto <strong>resta ora</strong> da spendere fino alla fine e quanto puoi spendere <strong>al giorno</strong>. Lo <strong>spendibile del periodo</strong> è invece il totale calcolato dall'inizio del periodo, <em>non il saldo di oggi</em>: «Come si calcola» ne mostra i passaggi e, sotto le cifre, vedi il saldo di oggi sui conti inclusi. Con dei budget di categoria attivi compare anche <strong>«Liberi dopo i budget»</strong>: è «resta ora» meno quanto ti rimane ancora da spendere sui tetti (uno sforamento non lo aumenta), cioè ciò che ti resta per tutte le spese <em>senza</em> un budget, con la cifra al giorno. Il box ti avvisa se hai budgetato più dello spendibile. Restano fuori dalla somma i budget con un periodo diverso (settimanali, annuali), il budget complessivo e le sotto-categorie già comprese in un budget sulla loro macro. Con «Cambia conti» scegli quali conti bancari includere: la scelta è la stessa del modal delle proposte.</p>
        <p>Con <strong>«Proponi budget»</strong> l'app calcola lo spendibile (quanto avevi a inizio periodo, al netto del debito delle carte, più le entrate, meno le spese <strong>fisse e programmate</strong> e la tua <strong>% di risparmio</strong>) e propone un tetto per categoria dalla <strong>mediana</strong> della tua spesa variabile storica: circa −15% sulle categorie discrezionali, 100% sulle essenziali. Se la somma dei tetti supera lo spendibile vengono <strong>ridotti in proporzione</strong> e accanto a ogni importo vedi il tetto di partenza. Ogni riga mostra l'anteprima <em>ora → proposto</em> (importo e periodo) e avvisa se una macro-categoria <strong>comprende già</strong> budget su sotto-categorie. Scegli se pianificare il periodo <strong>in corso o il successivo</strong>: con «Successivo» i nuovi budget partono dalla data indicata e quelli attuali restano invariati fino ad allora. La percentuale di risparmio si imposta anche in <strong>Impostazioni → Preferenze</strong>.</p>
      </>
    ),
  },
  {
    title: 'Scadenzario',
    emoji: '📅',
    content: (
      <>
        <p>Lo <strong>Scadenzario</strong> (in <strong>Gestione</strong>, o <strong>Menu → Gestione</strong> su mobile) è il registro unico dei tuoi <strong>movimenti futuri</strong>, in entrata e in uscita. Ha quattro schede: <strong>Piani a rate</strong>, <strong>Pianificate</strong>, <strong>Ricorrenti</strong> e <strong>Sospesi</strong>.</p>
        <p><strong>Piani a rate</strong> — per un debito o un credito <strong>dilazionato</strong>, anche a importo diverso per scadenza. Un <strong>Debito</strong> (es. un <strong>acquisto a rate</strong> o una tassa rateizzata) è una serie di uscite future; un <strong>Credito</strong> sono soldi che ti devono <strong>tornare</strong> (es. una spesa divisa con gli amici, con la <strong>controparte</strong> su ogni rata). Le rate puoi inserirle una a una oppure <strong>generarle da un totale</strong> (N rate mensili di pari importo) e poi ritoccare importi e date. La card mostra l'avanzamento <strong>«X su Y»</strong>, il residuo e la prossima rata; <strong>toccala</strong> per aprire il dettaglio con tutte le rate. Da lì puoi <strong>pagare più rate insieme</strong>: con la stessa data confluiscono in <strong>un'unica transazione</strong>. Nel piano scegli come paghi: <strong>addebito diretto</strong> (domiciliazione, es. un finanziamento: il conto è fisso ed entra nella proiezione di quel conto) oppure <strong>pagamento manuale</strong> (es. bollettini o F24 che paghi ogni volta da un conto diverso: il conto lo indichi quando registri la rata). Finché non le registri, le rate a pagamento manuale si comportano come i <strong>sospesi</strong>: non pesano su «Puoi spendere», proiezione e budget, ma le vedi elencate.</p>
        <p><strong>Pianificate</strong> — singole uscite o entrate future (bollette, spese previste). Con <strong>«Segna come pagato»</strong> viene creata automaticamente la transazione reale sul conto corretto, con la <strong>data prevista</strong> (correggibile se il pagamento è avvenuto in un altro giorno).</p>
        <p><strong>Ricorrenti</strong> — entrate/uscite che si ripetono (<strong>settimanale, mensile, annuale</strong>). L'app calcola la prossima scadenza; puoi eseguirle in un click, anche <strong>in anticipo</strong>. Per le voci dalla data certa ma dall'importo non sempre preciso (es. lo <strong>stipendio</strong>) spunta <strong>«Importo variabile (stima)»</strong>: l'importo è mostrato con <strong>~</strong> davanti, non viene mai registrato senza che tu confermi quello reale, e dopo ogni registrazione la stima si aggiorna alla <strong>mediana degli ultimi 3 importi</strong>. Proiezione e periodo di paga usano la stima.</p>
        <p>In cima alla scheda Ricorrenti una <strong>card di riepilogo</strong> somma le ricorrenti <strong>attive</strong> riportandole a un <strong>equivalente mensile</strong> (le settimanali ×52/12, le annuali ÷12): <strong>entrate, uscite e saldo netto</strong> al mese, più l'equivalente annuo. Le ricorrenti disattivate non contano. Se tra le attive ce ne sono a <strong>importo variabile</strong>, i totali che le includono sono preceduti da <strong>~</strong> (sono stime).</p>
        <p><strong>Sospesi</strong> — importi di cui conosci la cifra ma non ancora la <strong>data</strong> (es. un rimborso in arrivo, un debito che salderai ma non sai quando). Non compaiono in calendario o dashboard, e nella Proiezione solo se attivi esplicitamente <strong>«Includi sospesi»</strong> (stima, contati come se accadessero oggi). Puoi <strong>segnarli come incassati/pagati</strong> indicando la data al momento, oppure <strong>aggiungere una data</strong> modificandoli: da quel momento diventano una Pianificata a tutti gli effetti.</p>
        <p><strong>Promemoria «Scadenze da registrare»</strong> — al primo accesso della giornata un unico popup raccoglie tutto ciò che è in scadenza oggi o arretrato: <strong>ricorrenti, pianificate, rate e addebiti della carta</strong>. Se il movimento è già avvenuto (es. un <strong>addebito diretto</strong> sul conto) lo registri in un tocco, senza inserirlo a mano. Ogni voce usa la sua <strong>data prevista</strong>; per le voci <strong>in ritardo</strong> il popup ti chiede subito la data effettiva (proposta: quella prevista, con scorciatoia «Oggi»); per quelle di oggi non chiede nulla, e se serve <strong>tocca la data</strong> per correggerla. Le scadenze più vecchie di una settimana non sono preselezionate: spuntale solo se le hai davvero pagate. «Salta oggi» lo rimanda a domani: nel frattempo il badge nel menu resta visibile, e in cima a ogni scheda (Ricorrenti, Pianificate, Piani a rate) un banner <strong>«Rivedi e registra»</strong> riapre lo stesso riepilogo filtrato su quella scheda.</p>
        <p>Tutto ciò che inserisci qui (tranne i Sospesi finché restano senza data) confluisce nella <strong>Proiezione del saldo</strong> e nel <strong>Calendario</strong>, così vedi in anticipo l'impatto sui tuoi conti.</p>
      </>
    ),
  },
  {
    title: 'Calendario',
    emoji: '🗓️',
    content: (
      <>
        <p>Vista mensile del cash flow: ogni giorno mostra le transazioni reali, pianificate e ricorrenti previste. Il saldo giornaliero è calcolato in tempo reale.</p>
        <p>Clicca su un giorno per vedere il dettaglio e il saldo progressivo fino a quella data.</p>
      </>
    ),
  },
  {
    title: 'Dashboard',
    emoji: '📊',
    content: (
      <>
        <p>In cima trovi sempre l'<strong>Hero</strong> con la liquidità disponibile e le entrate/uscite del <strong>mese corrente</strong>. Sotto, una <strong>barra di azioni rapide</strong> (transazione, trasferimento, pianificata) e una fascia di <strong>tessere</strong> a colpo d'occhio: una per ogni carta di credito (debito e utilizzo), la prossima uscita, i budget a rischio. Poi il riquadro <strong>Puoi spendere</strong>.</p>
        <p>Tocca <strong>«Personalizza»</strong> in alto per <strong>mostrare/nascondere</strong> i riquadri e <strong>riordinarli</strong> con le frecce: barra azioni, tessere, puoi spendere, andamento del saldo, in scadenza, budget, trend mensile, spese per categoria, transazioni recenti e spese ricorrenti. La tua scelta viene ricordata su questo dispositivo. Il <strong>selettore del mese</strong> vive sui soli widget analitici (es. Spese per categoria): l'Hero resta sempre sul presente.</p>
        <p>Il riquadro <strong>Puoi spendere</strong> dice quanto puoi spendere <strong>in tutto</strong> fino al giorno prima del prossimo stipendio, con gli impegni già tolti, senza andare sotto zero. Se la cifra vale solo per oggi (perché è in arrivo un'entrata) lo dice, insieme a quanto diventa con le entrate previste. Sotto, una riga con l'esito confrontato con le <strong>spese abituali</strong> ancora da fare: <em>ci stai</em>, <em>ci stai di poco</em> o quanto ti manca. L'esito guarda solo i conti per le <strong>spese quotidiane</strong>: i conti di addebito e i risparmi restano nei dettagli, con l'indicazione se bastano a coprire quanto manca.</p>
        <p>Le <strong>spese abituali</strong> sono le categorie (anche sotto-categorie) in cui spendi in quasi tutti i periodi di paga, come alimentari, carburante o bar: per ognuna l'app prende quanto spendi di solito e toglie quanto hai già speso in questo periodo. Le categorie predefinite Regali e Viaggi non sono mai abituali; le spese una tantum (anche giroconti a persone o eventi) non vengono stimate: le vedi a parte.</p>
        <p>In <strong>Dettagli</strong> trovi le cose <strong>da controllare</strong> (conti che rischiano di andare sotto, scadenze senza conto o arretrate), le spese abituali gruppo per gruppo, ciò che resta <strong>fuori dallo spendibile</strong> (il <strong>margine</strong> dei conti di addebito e i <strong>risparmi</strong>, mai contati) e <strong>«Come si calcola»</strong>.</p>
        <p><strong>«Posso permettermelo?»</strong>, il bottone sotto l'esito, simula una spesa senza salvare nulla: indica importo, categoria, data (entro lo stipendio) e conto o carta. La risposta è <em>sì</em>, <em>puoi pagarla ma ti mette più in difficoltà</em> oppure <em>no</em>, con il confronto <strong>senza / con la spesa</strong> e l'avviso se superi un budget di quella categoria o se l'addebito della carta cade dopo lo stipendio. Se paghi da un conto di addebito il calcolo riguarda il <strong>margine</strong>; da un conto di risparmio ti ricorda di tenerli per gli imprevisti. Se la spesa <strong>sostituisce le tue solite uscite</strong> in quella categoria, spunta la casella. Con <strong>«Aggiungi alle pianificate»</strong> la salvi davvero.</p>
        <p>La card <strong>Andamento del saldo</strong> mostra solo gli <strong>impegni certi</strong> (ricorrenti, pianificate e addebiti delle carte) nel tempo.</p>
        <p>Tocca <strong>«Vedi dettaglio»</strong> per aprire la pagina <strong>Andamento del saldo</strong>: parte dall'orizzonte <strong>«Stipendio»</strong> (fino al prossimo accredito, con il saldo <strong>prima dello stipendio</strong> e il punto più basso), oppure fino a 24 mesi o un intervallo personalizzato. Attiva <strong>«Includi ritmo quotidiano»</strong> per vedere accanto alla linea degli impegni una seconda linea con le spese variabili stimate: puoi anche impostare a mano il tuo ritmo al giorno. In più: <strong>dettaglio per voce</strong> degli impegni futuri e uno <strong>scenario «what-if»</strong> per simulare una variazione di liquidità oggi.</p>
        <p>Il <strong>periodo di paga</strong> si imposta in <strong>Impostazioni → Preferenze</strong>: scegli la <strong>categoria dello stipendio</strong> (il prossimo accredito viene letto dalla pianificata o ricorrente di quella categoria, i periodi passati dagli accrediti registrati) e un <strong>giorno di paga</strong> di riserva.</p>
        <p>Nel widget <strong>Spese per categoria</strong> usa le frecce per navigare i mesi e confrontare le uscite.</p>
      </>
    ),
  },
  {
    title: 'Analisi',
    emoji: '🔍',
    content: (
      <>
        <p>La pagina <strong>Analisi</strong> (dal menu <strong>Analisi</strong>) serve a capire a fondo le tue spese e quanto possiedi. Guarda al passato e al presente; per il futuro c'è la <strong>Proiezione</strong>.</p>
        <p>Scegli come dividere il tempo: per <strong>periodo di paga</strong> (da uno stipendio al successivo, se l'hai impostato in Preferenze) oppure per <strong>mese</strong>, quanti periodi confrontare (3, 6 o 12) e, con le frecce, quale periodo analizzare. Le spese con carta contano alla <strong>data d'acquisto</strong>; trasferimenti e addebiti carta sono esclusi, così nulla viene contato due volte.</p>
        <p>Ogni spesa ha una <strong>natura</strong>: <strong>fissa</strong> (generata da una ricorrente), <strong>programmata</strong> (pianificate e rate) o <strong>variabile</strong> (tutto il resto, il ritmo quotidiano).</p>
        <p><strong>Spese</strong>: quanto hai speso rispetto alla media degli altri periodi (per il periodo in corso il confronto è <strong>alla stessa data</strong>), la composizione per natura, le spese variabili al giorno, il risparmio e una <strong>stima a fine periodo</strong>. <strong>Categorie</strong>: ogni categoria con l'andamento e lo scostamento dalla media, gli scostamenti notevoli segnalati; tocca una categoria per vederne i movimenti e le voci più ricorrenti. Con <strong>«Focus categoria»</strong> (bottone nella scheda, o dal dettaglio di una categoria) scegli una categoria, anche una sola sotto-categoria, e vedi <strong>quanto spesso compri e quanto spendi</strong>: transazioni e spesa per settimana (o per periodo, con «Tutti i periodi»), giorni medi tra un acquisto e l'altro, importo medio, ultimo acquisto, il confronto col periodo precedente e le descrizioni più frequenti. <strong>Abitudini</strong>: in quali giorni della settimana spendi di più, il calendario del periodo, le fasce d'importo e le voci che tornano spesso. <strong>Patrimonio</strong>: il <strong>patrimonio netto</strong> (liquidità più crediti, meno debito carte, rate residue e sospesi) e l'andamento della liquidità, anche per conto.</p>
      </>
    ),
  },
  {
    title: 'Profilo e valuta',
    emoji: '🪙',
    content: (
      <>
        <p>Apri il tuo <strong>profilo</strong> dall'avatar in alto a destra → <strong>Impostazioni</strong>: qui gestisci i dati account, la sicurezza e le <strong>preferenze</strong>.</p>
        <p>In <strong>Preferenze</strong> scegli la <strong>valuta</strong> usata in tutta l'app (€, $, £…): simbolo e formato degli importi si aggiornano <strong>ovunque all'istante</strong>, senza ricaricare.</p>
        <p>La valuta ti viene chiesta già in fase di <strong>registrazione</strong> (proposta in base alla lingua del dispositivo) e puoi cambiarla quando vuoi dal profilo.</p>
      </>
    ),
  },
];

function AccordionItem({ section, isOpen, onToggle }: {
  section: Section;
  isOpen: boolean;
  onToggle: () => void;
}) {
  return (
    <div className={`guide-item${isOpen ? ' is-open' : ''}`}>
      <button className="guide-item-btn" onClick={onToggle} type="button">
        <span className="guide-item-label">
          <span className="guide-item-emoji">{section.emoji}</span>
          {section.title}
        </span>
        <ChevronDown size={16} className="guide-item-chevron" />
      </button>
      <div className={`guide-item-body${isOpen ? ' is-open' : ''}`}>
        <div className="guide-item-body-inner">
          <div className="guide-item-content">
            {section.content}
          </div>
        </div>
      </div>
    </div>
  );
}

interface GuideModalProps {
  isOpen: boolean;
  onClose: () => void;
}

export default function GuideModal({ isOpen, onClose }: GuideModalProps) {
  const [openIdx, setOpenIdx] = useState<number | null>(0);

  const toggle = (i: number) => setOpenIdx((prev) => (prev === i ? null : i));

  return (
    <BaseModal isOpen={isOpen} title="Guida all'app" onClose={onClose}>
      <div className="guide-scroll">
        <p className="guide-intro">
          Seleziona una sezione per scoprire come funziona ogni parte dell'app.
        </p>
        <div className="guide-accordion">
          {SECTIONS.map((section, i) => (
            <AccordionItem
              key={section.title}
              section={section}
              isOpen={openIdx === i}
              onToggle={() => toggle(i)}
            />
          ))}
        </div>
      </div>
    </BaseModal>
  );
}
