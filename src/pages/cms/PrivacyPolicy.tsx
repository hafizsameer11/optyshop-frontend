import React from 'react';
import Navbar from '../../components/Navbar';
import Footer from '../../components/Footer';

const PrivacyPolicy: React.FC = () => {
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
            <span className="text-gray-600 uppercase">Privacy e note legali</span>
          </div>
        </div>
      </div>

      {/* Page Content */}
      <div className="container mx-auto px-4 py-12 md:py-16">
        <div className="max-w-4xl mx-auto">
          <h1 className="text-3xl md:text-4xl font-bold text-gray-900 mb-6 md:mb-8">
            Privacy e note legali
          </h1>

          <div className="prose prose-lg max-w-none text-gray-700 leading-relaxed">
            <h2 className="text-2xl font-bold text-gray-900 mt-8 mb-4">Informazioni societarie e titolare del trattamento</h2>
            <p>
              Il sito <strong>www.optyshops.it</strong> è gestito da <strong>Erremme Group S.r.l.</strong>
            </p>

            <h3 className="text-xl font-semibold text-gray-900 mt-6 mb-3">Sede legale</h3>
            <p>
              Viale Crotone 37/C, 88100 Catanzaro Lido (CZ), Italia.
            </p>

            <h3 className="text-xl font-semibold text-gray-900 mt-6 mb-3">Dati societari</h3>
            <ul className="list-disc pl-6 mb-4 space-y-2">
              <li><strong>Partita IVA:</strong> 03262010790</li>
              <li><strong>Numero REA:</strong> CZ-192829</li>
              <li><strong>Email:</strong> info@optyshops.it</li>
              <li><strong>Numero verde:</strong> 800 925 225</li>
            </ul>

            <h3 className="text-xl font-semibold text-gray-900 mt-6 mb-3">Marchi aziendali</h3>
            <p>
              Célie e The Anchor.
            </p>

            <h2 className="text-2xl font-bold text-gray-900 mt-8 mb-4">Riferimenti normativi</h2>
            <p>
              Le presenti note legali sono predisposte ai sensi dell'articolo 2250 del Codice civile e del D.Lgs. 70/2003 in materia di commercio elettronico.
            </p>
            <p>
              Il trattamento dei dati personali è disciplinato dal Regolamento UE 2016/679 (GDPR) e dal D.Lgs. 196/2003, come successivamente modificato dal D.Lgs. 101/2018.
            </p>

            <h2 className="text-2xl font-bold text-gray-900 mt-8 mb-4">Proprietà intellettuale</h2>
            <p>
              I contenuti, i loghi, le immagini e gli elementi grafici del sito sono tutelati dalla normativa vigente in materia di proprietà intellettuale. I marchi di terzi appartengono ai rispettivi titolari.
            </p>

            <h2 className="text-2xl font-bold text-gray-900 mt-8 mb-4">Protezione dei dati personali</h2>
            <p>
              Erremme Group S.r.l. è il titolare del trattamento dei dati personali raccolti nell'ambito delle attività di Optyshops.it, comprese quelle relative alla vendita di occhiali da vista con lenti graduate sulla base di prescrizione medica.
            </p>
            <p>
              Per informazioni riguardanti il trattamento dei dati personali, le finalità, le basi giuridiche, i periodi di conservazione e l'esercizio dei propri diritti, l'utente è invitato a consultare l'informativa sulla privacy completa.
            </p>

            <h2 className="text-2xl font-bold text-gray-900 mt-8 mb-4">Condizioni contrattuali</h2>
            <p>
              Gli acquisti effettuati attraverso Optyshops.it sono disciplinati dalle Condizioni Generali di Vendita, consultabili nell'apposita sezione del sito.
            </p>
          </div>
        </div>
      </div>

      <Footer />
    </div>
  );
};

export default PrivacyPolicy;
