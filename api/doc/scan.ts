// OCR serverless endpoint — extrait la date butoir d'une pièce (CNI ou justif domicile).
// Utilise Claude Haiku 5.5 (vision) avec un prompt ciblé et renvoie une date ISO (YYYY-MM-DD).

import type { VercelRequest, VercelResponse } from "@vercel/node";
import Anthropic from "@anthropic-ai/sdk";

type DocType = 'cni' | 'justif';

const PROMPTS: Record<DocType, string> = {
  cni: `Tu analyses une carte nationale d'identité française (CNI, nouveau ou ancien format) ou un passeport.
Extrais UNIQUEMENT la date d'expiration / de fin de validité du document (mention "Date d'expiration", "Valable jusqu'au", "Date of expiry", "Valid until").
Attention : la CNI contient aussi une date de naissance et une date de délivrance — ne les confonds pas. Priorité à l'expiration.
Réponds UNIQUEMENT en JSON strict : {"date":"YYYY-MM-DD","confidence":"high|medium|low","rawDetected":"texte exact de la date sur le document"}.
Si tu ne trouves pas de date d'expiration claire, renvoie date="".`,

  justif: `Tu analyses un justificatif de domicile français (facture EDF/Engie/Orange/SFR/Free, quittance de loyer, taxe habitation, attestation d'assurance habitation, etc.).
Extrais UNIQUEMENT la date d'émission du document (date de la facture / date d'édition / date du document).
Ignore les dates de paiement, d'échéance, de période de consommation ou d'anciennes factures mentionnées.
Réponds UNIQUEMENT en JSON strict : {"date":"YYYY-MM-DD","confidence":"high|medium|low","rawDetected":"texte exact de la date sur le document"}.
Si tu ne trouves pas de date d'émission claire, renvoie date="".`,
};

// Claude Vision accepte image/jpeg, image/png, image/gif, image/webp et application/pdf
const SUPPORTED_MIMES = new Set([
  'image/jpeg', 'image/png', 'image/gif', 'image/webp',
  'application/pdf',
]);

export default async function handler(req: VercelRequest, res: VercelResponse) {
  if (req.method !== "POST") {
    return res.status(405).json({ success: false, error: "Method not allowed" });
  }

  const apiKey = process.env.ANTHROPIC_API_KEY;
  if (!apiKey) {
    return res.status(500).json({ success: false, error: "ANTHROPIC_API_KEY manquant côté serveur" });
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
  if (!SUPPORTED_MIMES.has(mimeType)) {
    return res.status(400).json({ success: false, error: `Format non supporté (${mimeType}). JPG, PNG, GIF, WEBP ou PDF.` });
  }

  try {
    const anthropic = new Anthropic({ apiKey });
    const isPdf = mimeType === 'application/pdf';

    const contentBlock: any = isPdf
      ? {
          type: "document",
          source: { type: "base64", media_type: "application/pdf", data: imageBase64 },
        }
      : {
          type: "image",
          source: { type: "base64", media_type: mimeType, data: imageBase64 },
        };

    const result = await anthropic.messages.create({
      model: "claude-haiku-5-5",
      max_tokens: 300,
      messages: [
        {
          role: "user",
          content: [
            contentBlock,
            { type: "text", text: PROMPTS[docType] },
          ],
        },
        // Prefill : force Claude à commencer sa réponse par `{` → JSON garanti
        { role: "assistant", content: "{" },
      ],
    });

    const textBlock = result.content.find((b: any) => b.type === "text") as { type: "text"; text: string } | undefined;
    const raw = (textBlock?.text ?? "").trim();
    // Le prefill `{` est mangé par l'API, on le remet au début
    let candidate = raw.startsWith("{") ? raw : "{" + raw;
    // Nettoyage éventuel des backticks
    candidate = candidate.replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/i, '').trim();
    // Si Claude a ajouté du texte après le JSON, on tronque au dernier `}`
    const lastBrace = candidate.lastIndexOf("}");
    if (lastBrace > 0) candidate = candidate.slice(0, lastBrace + 1);

    let parsed: { date: string; confidence: string; rawDetected: string };
    try {
      parsed = JSON.parse(candidate);
    } catch {
      return res.status(502).json({ success: false, error: "Réponse Claude non JSON", raw });
    }

    const date = parsed.date && /^\d{4}-\d{2}-\d{2}$/.test(parsed.date) ? parsed.date : null;

    return res.json({
      success: true,
      date,
      confidence: parsed.confidence || "low",
      rawDetected: parsed.rawDetected || "",
    });
  } catch (err: any) {
    console.error("doc/scan error:", err?.message || err);
    const status = err?.status || 500;
    return res.status(status).json({ success: false, error: err?.message || "Erreur OCR" });
  }
}
