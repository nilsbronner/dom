// OCR serverless endpoint — extrait la date butoir d'une pièce (CNI ou justif domicile).
// Utilise Gemini 2.0 Flash avec un prompt ciblé et renvoie une date ISO (YYYY-MM-DD).

import type { VercelRequest, VercelResponse } from "@vercel/node";
import { GoogleGenAI, Type } from "@google/genai";

type DocType = 'cni' | 'justif';

const PROMPTS: Record<DocType, string> = {
  cni: `Tu analyses une carte nationale d'identité française (CNI, nouveau ou ancien format) ou un passeport.
Extrais UNIQUEMENT la date d'expiration / de fin de validité du document (mention "Date d'expiration", "Valable jusqu'au", "Date of expiry", "Valid until").
Attention : la CNI contient aussi une date de naissance et une date de délivrance — ne les confonds pas. Priorité à l'expiration.
Renvoie la date au format ISO YYYY-MM-DD.
Si tu ne trouves pas de date d'expiration claire, renvoie null.`,

  justif: `Tu analyses un justificatif de domicile français (facture EDF/Engie/Orange/SFR/Free, quittance de loyer, taxe habitation, attestation d'assurance habitation, etc.).
Extrais UNIQUEMENT la date d'émission du document (date de la facture / date d'édition / date du document).
Ignore les dates de paiement, d'échéance, de période de consommation ou d'anciennes factures mentionnées.
Renvoie la date au format ISO YYYY-MM-DD.
Si tu ne trouves pas de date d'émission claire, renvoie null.`,
};

const responseSchema = {
  type: Type.OBJECT,
  properties: {
    date: {
      type: Type.STRING,
      description: "Date au format YYYY-MM-DD, ou chaîne vide si introuvable",
    },
    confidence: {
      type: Type.STRING,
      description: "high | medium | low",
    },
    rawDetected: {
      type: Type.STRING,
      description: "Texte exact de la date tel qu'il apparaît sur le document",
    },
  },
  required: ["date", "confidence", "rawDetected"],
};

export default async function handler(req: VercelRequest, res: VercelResponse) {
  if (req.method !== "POST") {
    return res.status(405).json({ success: false, error: "Method not allowed" });
  }

  const apiKey = process.env.GEMINI_API_KEY || process.env.API_KEY;
  if (!apiKey) {
    return res.status(500).json({ success: false, error: "GEMINI_API_KEY manquant côté serveur" });
  }

  const { imageBase64, mimeType, docType } = (req.body || {}) as {
    imageBase64?: string;
    mimeType?: string;
    docType?: DocType;
  };

  if (!imageBase64 || !mimeType) {
    return res.status(400).json({ success: false, error: "imageBase64 et mimeType requis" });
  }
  if (docType !== "cni" && docType !== "justif") {
    return res.status(400).json({ success: false, error: "docType doit être 'cni' ou 'justif'" });
  }

  try {
    const ai = new GoogleGenAI({ apiKey });
    const result = await ai.models.generateContent({
      model: "gemini-2.0-flash",
      contents: [
        {
          role: "user",
          parts: [
            { inlineData: { data: imageBase64, mimeType } },
            { text: PROMPTS[docType] },
          ],
        },
      ],
      config: {
        responseMimeType: "application/json",
        responseSchema,
        temperature: 0,
      },
    });

    const text = result.text ?? "";
    let parsed: { date: string; confidence: string; rawDetected: string };
    try {
      parsed = JSON.parse(text);
    } catch {
      return res.status(502).json({ success: false, error: "Réponse Gemini non JSON", raw: text });
    }

    // Normalisation : empty string → null
    const date = parsed.date && /^\d{4}-\d{2}-\d{2}$/.test(parsed.date) ? parsed.date : null;

    return res.json({
      success: true,
      date,
      confidence: parsed.confidence || "low",
      rawDetected: parsed.rawDetected || "",
    });
  } catch (err: any) {
    console.error("doc/scan error:", err?.message || err);
    return res.status(500).json({ success: false, error: err?.message || "Erreur OCR" });
  }
}
