// Service client : scan OCR d'une pièce pour en extraire la date butoir.
// Lit le fichier en base64, l'envoie à /api/doc/scan, retourne la date ISO.

export type DocScanType = 'cni' | 'justif';

export interface ScanResult {
  date: string | null;         // YYYY-MM-DD ou null si introuvable
  confidence: 'high' | 'medium' | 'low';
  rawDetected: string;
}

// Convertit un File (image ou PDF) en base64 pur (sans préfixe data:)
const fileToBase64 = (file: File): Promise<string> =>
  new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = reader.result as string;
      const comma = result.indexOf(',');
      resolve(comma >= 0 ? result.slice(comma + 1) : result);
    };
    reader.onerror = () => reject(new Error('Lecture fichier échouée'));
    reader.readAsDataURL(file);
  });

// Vérifie les types acceptés par Gemini pour inlineData
const SUPPORTED_MIMES = [
  'image/jpeg', 'image/png', 'image/webp', 'image/heic', 'image/heif',
  'application/pdf',
];

export async function scanDocDate(file: File, docType: DocScanType): Promise<ScanResult> {
  if (!SUPPORTED_MIMES.includes(file.type)) {
    throw new Error(`Format non supporté (${file.type || 'inconnu'}). Utilise JPG, PNG, WEBP, HEIC ou PDF.`);
  }
  // Limite pragmatique : 15 MB (base64 ajoute ~33%, on reste sous la limite serveur de 20 MB)
  if (file.size > 15 * 1024 * 1024) {
    throw new Error('Fichier trop volumineux (>15 Mo). Compresse l\'image avant d\'envoyer.');
  }

  const imageBase64 = await fileToBase64(file);
  const res = await fetch('/api/doc/scan', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ imageBase64, mimeType: file.type, docType }),
  });
  const json = await res.json();
  if (!res.ok || !json?.success) {
    throw new Error(json?.error || `Erreur serveur (${res.status})`);
  }
  return {
    date: json.date ?? null,
    confidence: (json.confidence as ScanResult['confidence']) || 'low',
    rawDetected: json.rawDetected || '',
  };
}
