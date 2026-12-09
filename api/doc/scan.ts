// OCR serverless endpoint — extrait la date butoir d'une pièce (CNI ou justif domicile).
// Utilise Claude Haiku 5.5 (vision) avec un prompt ciblé et renvoie une date ISO (YYYY-MM-DD).

import type { VercelRequest, VercelResponse } from "@vercel/node";
import Anthropic from "@anthropic-ai/sdk";

type DocType = 'cni' | 'justif';

const PROMPTS: Record<DocType, string> = {
  cni: `Tu analyses une carte nationale d'identité française (CNI, nouveau ou ancien format) ou un passeport.
Extrais UNIQUEMENT la date d'expiration / de fin de validité du document (mention "Date d'expiration", "Valable jusqu'au", "Date of expiry", "Valid until").
Attention : la CNI contient aussi une date de naissance et une date de délivrance — ne les confonds pas. Priorité à l'expiration.
Appelle l'outil renvoyer_date avec la date au format YYYY-MM-DD. Si tu ne trouves pas de date d'expiration claire, renvoie date="".`,

  justif: `Tu analyses un justificatif de domicile français (facture EDF/Engie/Orange/SFR/Free, quittance de loyer, taxe habitation, attestation d'assurance habitation, etc.).
Extrais UNIQUEMENT la date d'émission du document (date de la facture / date d'édition / date du document).
Ignore les dates de paiement, d'échéance, de période de consommation ou d'anciennes factures mentionnées.
Appelle l'outil renvoyer_date avec la date au format YYYY-MM-DD. Si tu ne trouves pas de date d'émission claire, renvoie date="".`,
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
      max_tokens: 400,
      tools: [
        {
          name: "renvoyer_date",
          description: "Renvoie la date extraite du document au format ISO.",
          input_schema: {
            type: "object",
            properties: {
              date: {
                type: "string",
                description: "Date au format YYYY-MM-DD, ou chaîne vide si introuvable.",
              },
              confidence: {
                type: "string",
                enum: ["high", "medium", "low"],
                description: "Niveau de confiance de l'extraction.",
              },
              rawDetected: {
                type: "string",
                description: "Texte exact de la date tel qu'il apparaît sur le document.",
              },
            },
            required: ["date", "confidence", "rawDetected"],
          },
        },
      ],
      tool_choice: { type: "tool", name: "renvoyer_date" },
      messages: [
        {
          role: "user",
          content: [
            contentBlock,
            { type: "text", text: PROMPTS[docType] },
          ],
        },
      ],
    });

    // Avec tool_choice forcé, la réponse contient un bloc tool_use avec l'input structuré
    const toolUse = result.content.find((b: any) => b.type === "tool_use") as
      | { type: "tool_use"; name: string; input: { date: string; confidence: string; rawDetected: string } }
      | undefined;

    if (!toolUse) {
      return res.status(502).json({ success: false, error: "Claude n'a pas appelé l'outil renvoyer_date", raw: JSON.stringify(result.content) });
    }
    const parsed = toolUse.input;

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
