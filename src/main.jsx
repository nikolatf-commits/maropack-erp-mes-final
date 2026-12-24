import React from 'react'
import ReactDOM from 'react-dom/client'
import App from './App.jsx'
import './pro-ui.css'
import './styles/maropack-phase2.css'

// SAMO-OPORAVAK POSLE DEPLOYA: kad se posle novog deploya promene imena „chunk"
// fajlova, stara otvorena verzija ne može da dovuče stari modul (npr. ListaKalkulacija-xxx.js)
// → „Failed to fetch dynamically imported module". Tada jednom OSVEŽI stranicu da se
// povuče nova verzija. Zaštita od petlje: osveži najviše jednom u 60 s.
(function () {
  if (typeof window === 'undefined') return;
  const osveziJednom = function () {
    try {
      const sada = Date.now();
      const zadnje = Number(sessionStorage.getItem('mp_chunk_reload') || 0);
      if (sada - zadnje < 60000) return; // već smo skoro osvežili — ne vrti petlju
      sessionStorage.setItem('mp_chunk_reload', String(sada));
      window.location.reload();
    } catch (e) { try { window.location.reload(); } catch (e2) {} }
  };
  const jeChunkGreska = function (msg) {
    msg = String(msg || '');
    return /Failed to fetch dynamically imported module|error loading dynamically imported module|Importing a module script failed|ChunkLoadError/i.test(msg);
  };
  // Vite emituje ovaj događaj kad preload „chunk"-a padne.
  window.addEventListener('vite:preloadError', function () { osveziJednom(); });
  window.addEventListener('error', function (e) { if (jeChunkGreska(e && e.message)) osveziJednom(); });
  window.addEventListener('unhandledrejection', function (e) {
    const r = e && e.reason; const m = (r && (r.message || r)) || '';
    if (jeChunkGreska(m)) osveziJednom();
  });
})();

ReactDOM.createRoot(document.getElementById('root')).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
)
