// Contrôle continu : calcul du statut de validité des documents clients.
// Statuts :
//   - valid         : document valide
//   - expiring_soon : alerte, à renouveler bientôt
//   - expired       : hors délai, à régulariser d'urgence
//   - unknown       : date pas renseignée

import type { DossierDomiciliation, DocMeta, DocsMeta } from "../types";

export type DocStatus = 'valid' | 'expiring_soon' | 'expired' | 'unknown';

// Seuils d'alerte
export const ALERT_DAYS_CNI = 60;        // CNI : alerte 60j avant expiration
export const JUSTIF_MAX_MONTHS = 3;      // Justif domicile : limite TRACFIN 3 mois
export const JUSTIF_ALERT_MONTHS = 2;    // Justif domicile : alerte à 2 mois

// --- Catégories de documents ---
// Avec échéance stricte (CNI = expiration, Justif = fraîcheur TRACFIN)
export const TRACKED_DOCS = [
  { key: 'cniGerant' as const,            label: 'CNI gérant',             type: 'expiration' as const },
  { key: 'cniBeneficiaires' as const,     label: 'CNI bénéficiaires',      type: 'expiration' as const },
  { key: 'justifDomicileGerant' as const, label: 'Justif. domicile',       type: 'freshness' as const },
];

// Sans échéance temporelle — on garde juste la date de dernière mise à jour
export const UNTRACKED_DOCS = [
  { key: 'kbis' as const,                 label: 'Kbis' },
  { key: 'statuts' as const,              label: 'Statuts' },
  { key: 'attestationCompta' as const,    label: 'Attestation compta' },
  { key: 'listeBeneficiaires' as const,   label: 'Liste BE' },
  { key: 'contratSigne' as const,         label: 'Contrat signé' },
];

export type TrackedDocKey = typeof TRACKED_DOCS[number]['key'];
export type UntrackedDocKey = typeof UNTRACKED_DOCS[number]['key'];

// Calcul du statut pour une CNI (basé sur dateExpiration)
export function getCniStatus(meta?: DocMeta): { status: DocStatus; daysUntil: number | null } {
  if (!meta?.dateExpiration) return { status: 'unknown', daysUntil: null };
  const exp = new Date(meta.dateExpiration).getTime();
  const now = Date.now();
  const days = Math.floor((exp - now) / 86400000);
  if (days < 0) return { status: 'expired', daysUntil: days };
  if (days <= ALERT_DAYS_CNI) return { status: 'expiring_soon', daysUntil: days };
  return { status: 'valid', daysUntil: days };
}

// Calcul du statut pour un justif de domicile (basé sur dateDocument + règle 3 mois)
export function getJustifStatus(meta?: DocMeta): { status: DocStatus; monthsOld: number | null } {
  if (!meta?.dateDocument) return { status: 'unknown', monthsOld: null };
  const doc = new Date(meta.dateDocument).getTime();
  const now = Date.now();
  const months = (now - doc) / (86400000 * 30.44);
  if (months > JUSTIF_MAX_MONTHS) return { status: 'expired', monthsOld: months };
  if (months >= JUSTIF_ALERT_MONTHS) return { status: 'expiring_soon', monthsOld: months };
  return { status: 'valid', monthsOld: months };
}

// Statut global du dossier (pire statut parmi les docs trackés)
const STATUS_RANK: Record<DocStatus, number> = { expired: 3, expiring_soon: 2, unknown: 1, valid: 0 };

export function getDossierDocStatus(d: DossierDomiciliation): {
  cniGerant: DocStatus;
  cniBeneficiaires: DocStatus;
  justifDomicileGerant: DocStatus;
  worst: DocStatus;
  worstKey: TrackedDocKey | null;
} {
  const m = d.docsMeta || {};
  const cniG = getCniStatus(m.cniGerant).status;
  const cniBE = getCniStatus(m.cniBeneficiaires).status;
  const justif = getJustifStatus(m.justifDomicileGerant).status;

  const entries: [TrackedDocKey, DocStatus][] = [
    ['cniGerant', cniG],
    ['cniBeneficiaires', cniBE],
    ['justifDomicileGerant', justif],
  ];
  const sorted = [...entries].sort((a, b) => STATUS_RANK[b[1]] - STATUS_RANK[a[1]]);
  const [worstKey, worst] = sorted[0];

  return { cniGerant: cniG, cniBeneficiaires: cniBE, justifDomicileGerant: justif, worst, worstKey };
}

// Compte des statuts à travers tous les dossiers
export function countStatuses(dossiers: DossierDomiciliation[]): Record<DocStatus, number> {
  const counts: Record<DocStatus, number> = { valid: 0, expiring_soon: 0, expired: 0, unknown: 0 };
  for (const d of dossiers) {
    const { worst } = getDossierDocStatus(d);
    counts[worst]++;
  }
  return counts;
}

// Formatage utilisateur-friendly
export function formatDocStatus(key: TrackedDocKey, meta?: DocMeta): string {
  if (key === 'justifDomicileGerant') {
    const { status, monthsOld } = getJustifStatus(meta);
    if (status === 'unknown') return 'Date inconnue';
    if (status === 'expired') return `Dépassé (${monthsOld!.toFixed(1)} mois)`;
    if (status === 'expiring_soon') return `À renouveler (${monthsOld!.toFixed(1)} mois)`;
    return `OK (${monthsOld!.toFixed(1)} mois)`;
  }
  const { status, daysUntil } = getCniStatus(meta);
  if (status === 'unknown') return 'Date inconnue';
  if (status === 'expired') return `Expirée depuis ${Math.abs(daysUntil!)}j`;
  if (status === 'expiring_soon') return `Expire dans ${daysUntil}j`;
  return `OK (${daysUntil}j)`;
}

// Génère un email de relance pour les docs expirants d'un dossier
export function buildRenewalEmail(d: DossierDomiciliation): { subject: string; body: string } | null {
  const status = getDossierDocStatus(d);
  const issues: string[] = [];

  if (status.cniGerant === 'expired' || status.cniGerant === 'expiring_soon') {
    const { daysUntil } = getCniStatus(d.docsMeta?.cniGerant);
    issues.push(
      status.cniGerant === 'expired'
        ? `- Votre carte nationale d'identité a expiré depuis ${Math.abs(daysUntil!)} jours. Merci de nous transmettre une pièce d'identité en cours de validité.`
        : `- Votre carte nationale d'identité expire dans ${daysUntil} jours. Nous vous invitons à anticiper son renouvellement et à nous faire parvenir la nouvelle dès émission.`
    );
  }

  if (status.cniBeneficiaires === 'expired' || status.cniBeneficiaires === 'expiring_soon') {
    const { daysUntil } = getCniStatus(d.docsMeta?.cniBeneficiaires);
    issues.push(
      status.cniBeneficiaires === 'expired'
        ? `- La CNI d'un bénéficiaire effectif est expirée depuis ${Math.abs(daysUntil!)} jours. Merci de nous transmettre les nouvelles pièces d'identité des bénéficiaires.`
        : `- La CNI d'un bénéficiaire effectif expire dans ${daysUntil} jours. Merci d'anticiper le renouvellement.`
    );
  }

  if (status.justifDomicileGerant === 'expired' || status.justifDomicileGerant === 'expiring_soon') {
    issues.push(
      status.justifDomicileGerant === 'expired'
        ? `- Votre justificatif de domicile a plus de 3 mois. Dans le cadre de nos obligations LCB-FT (loi n°2016-1691), nous devons disposer d'un justificatif récent. Merci de nous fournir un justificatif de domicile daté de moins de 3 mois (quittance EDF, facture internet, quittance de loyer...).`
        : `- Votre justificatif de domicile approche la limite de 3 mois. Pour maintenir la conformité TRACFIN, merci de nous transmettre un nouveau justificatif de domicile récent.`
    );
  }

  if (issues.length === 0) return null;

  const subject = `[GRUB Domiciliation] Mise à jour de vos pièces justificatives — ${d.raisonSociale}`;
  const body = `Bonjour ${d.prenomGerant || ''} ${d.nomGerant || ''},

Dans le cadre du suivi de votre domiciliation chez GRUB et de nos obligations réglementaires LCB-FT (lutte contre le blanchiment de capitaux et le financement du terrorisme), nous constatons que certaines de vos pièces justificatives nécessitent une mise à jour :

${issues.join('\n\n')}

Merci de nous transmettre les documents mis à jour à votre convenance par email ou en les déposant à notre accueil.

Nous restons à votre disposition pour toute question.

Cordialement,
L'équipe GRUB Domiciliation`;

  return { subject, body };
}
