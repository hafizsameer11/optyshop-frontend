import React from 'react';
import Navbar from '../../components/Navbar';
import Footer from '../../components/Footer';

const TermsOfService: React.FC = () => {
  return (
    <div className="bg-white min-h-screen">
      <Navbar />

      {/* Breadcrumbs */}
      <div className="bg-white py-6 md:py-8 px-4 md:px-6 border-b-4 border-teal-500">
        <div className="w-[90%] mx-auto">
          <div className="flex flex-wrap items-center gap-2 md:gap-4 text-xs md:text-sm mb-4 md:mb-6">
            <div className="flex items-center gap-2 text-teal-500">
              <svg className="w-3 md:w-4 h-3 md:h-4" fill="currentColor" viewBox="0 0 20 20">
                <path d="M10.707 2.293a1 1 0 00-1.414 0l-7 7a1 1 0 001.414 1.414L4 10.414V17a1 1 0 001 1h2a1 1 0 001-1v-2a1 1 0 011-1h2a1 1 0 011 1v2a1 1 0 001 1h2a1 1 0 001-1v-6.586l.293.293a1 1 0 001.414-1.414l-7-7z" />
              </svg>
              <span>HOME</span>
            </div>
            <span className="text-teal-500">/</span>
            <span className="text-gray-600 uppercase">Condizioni di utilizzo</span>
          </div>
        </div>
      </div>

      {/* Page Content */}
      <div className="container mx-auto px-4 py-12 md:py-16">
        <div className="max-w-4xl mx-auto">
          <h1 className="text-3xl md:text-4xl font-bold text-gray-900 mb-6 md:mb-8">
            Termini e condizioni di utilizzo e di vendita online
          </h1>

          <div className="prose prose-lg max-w-none text-gray-700 leading-relaxed">
            <p className="text-sm text-gray-500 italic mb-6">
              BOZZA DA COMPLETARE E VERIFICARE PRIMA DELLA PUBBLICAZIONE · Aggiornamento: 23 novembre 2026
            </p>

            <h2 className="text-2xl font-bold text-gray-900 mt-8 mb-4">1. Titolare del sito e venditore</h2>
            <p>
              Il sito <strong>www.optyshops.it</strong> è gestito da Erremme Group S.r.l., con sede legale indicata in Viale Crotone 37/C, Catanzaro Lido (CZ), Italia. Partita IVA: 03262010790. Numero REA/Registro imprese: Cz-192829. Contatti per assistenza e reclami: info@optyshops.it; Telefono: 800-925225. I dati societari devono essere verificati con una visura camerale prima della pubblicazione.
            </p>

            <h2 className="text-2xl font-bold text-gray-900 mt-8 mb-4">2. Ambito di applicazione</h2>
            <p>
              Queste condizioni disciplinano l'accesso e l'utilizzo del Sito e gli acquisti effettuati tramite il Sito da consumatori. Prima di inoltrare un ordine, il cliente può consultare e conservare queste condizioni. Eventuali condizioni specifiche, rese note prima dell'ordine, integrano le presenti disposizioni.
            </p>

            <h2 className="text-2xl font-bold text-gray-900 mt-8 mb-4">3. Utilizzo del sito e account</h2>
            <p>
              L'utente si impegna a utilizzare il Sito in modo lecito e a fornire informazioni corrette e aggiornate. Se è prevista la registrazione di un account, l'utente deve custodire con cura le credenziali e segnalare accessi non autorizzati. L'acquisto da parte di minori deve avvenire tramite chi esercita la responsabilità genitoriale o altra persona legalmente autorizzata.
            </p>

            <h2 className="text-2xl font-bold text-gray-900 mt-8 mb-4">4. Prodotti e informazioni</h2>
            <p>
              Il Sito propone prodotti ottici, tra cui montature da vista e occhiali da sole, secondo la disponibilità indicata. Le caratteristiche essenziali, le eventuali opzioni, il prezzo e le informazioni pertinenti sono riportati nella scheda prodotto. Le immagini sono illustrative: la descrizione e le specifiche comunicate prima dell'acquisto costituiscono il riferimento contrattuale. Eventuali prodotti personalizzati, lenti graduate o dispositivi soggetti a regole particolari richiedono condizioni e informazioni specifiche, da integrare prima della loro vendita online.
            </p>

            <h2 className="text-2xl font-bold text-gray-900 mt-8 mb-4">5. Prezzi e pagamenti</h2>
            <p>
              I prezzi esposti ai consumatori sono espressi in euro e comprensivi delle imposte applicabili, salvo indicazione chiara e legittima. Prima della conferma dell'ordine vengono mostrati i costi di consegna e gli eventuali ulteriori oneri. I metodi di pagamento effettivamente disponibili sono indicati durante il checkout. Non vengono applicati costi aggiuntivi non comunicati e accettati dal cliente.
            </p>

            <h2 className="text-2xl font-bold text-gray-900 mt-8 mb-4">6. Procedura d'ordine</h2>
            <p>
              Il cliente seleziona i prodotti, verifica il riepilogo dell'ordine, i dati di consegna, il prezzo totale e le presenti condizioni, quindi procede con il comando che rende esplicito l'obbligo di pagamento. Il cliente riceve conferma dell'ordine su un supporto durevole, normalmente tramite email. Le informazioni su disponibilità e conclusione del contratto devono rispecchiare il funzionamento effettivo del checkout.
            </p>

            <h2 className="text-2xl font-bold text-gray-900 mt-8 mb-4">7. Spedizione e consegna</h2>
            <p>
              Le aree servite, le modalità di spedizione, i relativi costi e i tempi stimati vengono indicati prima dell'acquisto. Salvo diverso termine concordato, la consegna al consumatore avviene senza ingiustificato ritardo ed entro 30 giorni dalla conclusione del contratto, ai sensi della normativa applicabile. In caso di problemi di consegna, il cliente può contattare l'assistenza ai recapiti indicati nella sezione 1.
            </p>

            <h2 className="text-2xl font-bold text-gray-900 mt-8 mb-4">8. Diritto di recesso</h2>
            <p>
              Salve le eccezioni previste dalla legge, il consumatore che acquista a distanza può recedere senza motivazione entro 14 giorni dal giorno in cui acquisisce il possesso fisico del bene. Per esercitare il recesso deve comunicare una decisione esplicita alla Società, utilizzando i contatti indicati nella sezione 1, entro il termine previsto. La Società rimborsa i pagamenti dovuti secondo i tempi e le modalità previsti dalla legge; può trattenere il rimborso fino alla ricezione dei beni o alla prova della loro rispedizione, quando consentito. Il cliente deve rispedire i beni entro 14 giorni dalla comunicazione del recesso. Le spese dirette di restituzione sono a carico del consumatore soltanto se tale circostanza è stata correttamente comunicata prima dell'acquisto. Le eccezioni al recesso, tra cui beni confezionati su misura o chiaramente personalizzati, si applicano solo nei casi previsti dalla legge e devono essere comunicate in modo specifico prima dell'ordine. La disciplina completa, il modulo tipo di recesso e l'indirizzo di restituzione devono essere pubblicati e verificati prima dell'attivazione delle vendite.
            </p>

            <h2 className="text-2xl font-bold text-gray-900 mt-8 mb-4">9. Garanzia legale di conformità</h2>
            <p>
              Ai consumatori si applica la garanzia legale di conformità prevista dal Codice del Consumo. In caso di difetto di conformità, il cliente ha diritto ai rimedi previsti dalla legge, inclusi, quando ne ricorrono le condizioni, riparazione, sostituzione, riduzione del prezzo o risoluzione del contratto. Nessuna disposizione di queste condizioni limita i diritti inderogabili del consumatore.
            </p>

            <h2 className="text-2xl font-bold text-gray-900 mt-8 mb-4">10. Proprietà intellettuale</h2>
            <p>
              I contenuti originali del Sito, inclusi testi, elementi grafici, software e segni distintivi, sono protetti dalla normativa applicabile e appartengono ai rispettivi titolari o sono utilizzati in base ad autorizzazione. I marchi dei produttori presenti nel catalogo rimangono di proprietà dei rispettivi titolari. Non è consentito riutilizzare i contenuti del Sito in violazione dei diritti applicabili.
            </p>

            <h2 className="text-2xl font-bold text-gray-900 mt-8 mb-4">11. Comportamenti vietati</h2>
            <p>
              È vietato utilizzare il Sito per attività illecite, tentare accessi non autorizzati, interferire con il funzionamento dei servizi o violare diritti di terzi. La Società può adottare misure proporzionate e lecite per proteggere il Sito e gli utenti.
            </p>

            <h2 className="text-2xl font-bold text-gray-900 mt-8 mb-4">12. Disponibilità del servizio e link esterni</h2>
            <p>
              La Società può effettuare interventi di manutenzione e aggiornamento del Sito. Eventuali link a siti di terzi non implicano che la Società ne controlli i contenuti. Restano salvi i diritti inderogabili dei consumatori e le responsabilità previste dalla legge.
            </p>

            <h2 className="text-2xl font-bold text-gray-900 mt-8 mb-4">13. Privacy e cookie</h2>
            <p>
              Il trattamento dei dati personali è descritto nell'Informativa privacy del Sito. L'uso di cookie e strumenti analoghi è descritto nell'apposita Cookie Policy. Questi documenti devono essere predisposti separatamente, con informazioni e contatti effettivi della Società.
            </p>

            <h2 className="text-2xl font-bold text-gray-900 mt-8 mb-4">14. Reclami e contatti</h2>
            <p>
              Per informazioni, assistenza, reclami, richieste relative agli ordini, garanzia o recesso, il cliente può utilizzare i recapiti della sezione 1. Eventuali procedure extragiudiziali di risoluzione delle controversie vengono indicate quando pertinenti e previste dalla normativa vigente.
            </p>

            <h2 className="text-2xl font-bold text-gray-900 mt-8 mb-4">15. Legge applicabile e controversie</h2>
            <p>
              Il rapporto è disciplinato dalla legge italiana, fatti salvi i diritti inderogabili eventualmente riconosciuti al consumatore dalla normativa applicabile. Per le controversie con consumatori, la competenza territoriale è determinata secondo le norme inderogabili, incluso, ove applicabile, il foro del luogo di residenza o domicilio del consumatore.
            </p>

            <h2 className="text-2xl font-bold text-gray-900 mt-8 mb-4">16. Modifiche delle condizioni</h2>
            <p>
              La Società può aggiornare queste condizioni per il futuro, pubblicando la versione aggiornata sul Sito. Per gli ordini già conclusi restano applicabili le condizioni vigenti al momento dell'acquisto, salvo diversa disposizione di legge.
            </p>

            <h2 className="text-2xl font-bold text-gray-900 mt-8 mb-4">Verifiche necessarie prima della pubblicazione</h2>
            <ul className="list-disc pl-6 mb-4 space-y-2">
              <li>Confermare denominazione societaria esatta, sede legale, P. IVA, REA e dati obbligatori.</li>
              <li>Inserire email di assistenza, eventuale PEC e telefono effettivamente presidiato.</li>
              <li>Confermare se il Sito vende solo montature/occhiali da sole oppure anche lenti graduate e prodotti personalizzati.</li>
              <li>Confermare paesi serviti, corrieri, costi e tempi di spedizione, indirizzo resi e modalità di rimborso.</li>
              <li>Confermare funzionamento effettivo di account, checkout, pagamenti e conferma ordine.</li>
              <li>Integrare informativa precontrattuale completa, istruzioni e modulo tipo di recesso.</li>
              <li>Predisporre Privacy Policy e Cookie Policy autonome.</li>
              <li>Verifica finale con consulente legale esperto di e-commerce prima della pubblicazione.</li>
            </ul>
          </div>
        </div>
      </div>

      <Footer />
    </div>
  );
};

export default TermsOfService;
