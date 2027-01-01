import { initializeApp, cert, getApps } from "firebase-admin/app";
import { getFirestore } from "firebase-admin/firestore";

// Inicialización perezosa: el servidor arranca aunque falte la credencial;
// el endpoint de reportes responde 503 hasta que se configure.
let firestore = null;
let intentado = false;

function inicializar() {
  if (intentado) return firestore;
  intentado = true;
  try {
    const cuenta = process.env.FIREBASE_SERVICE_ACCOUNT;
    if (cuenta) {
      const credenciales = JSON.parse(cuenta);
      if (getApps().length === 0) {
        initializeApp({ credential: cert(credenciales) });
      }
    } else if (process.env.GOOGLE_APPLICATION_CREDENTIALS) {
      if (getApps().length === 0) {
        initializeApp();
      }
    } else {
      return null;
    }
    firestore = getFirestore();
  } catch (err) {
    console.error("No se pudo inicializar firebase-admin:", err.message);
    firestore = null;
  }
  return firestore;
}

export function obtenerFirestore() {
  return inicializar();
}
