// Contrôle continu : tableau de suivi de la validité des documents clients.
// Statuts calculés à la volée depuis d.docsMeta — pas de scan planifié.

import React, { useState, useEffect, useMemo } from 'react';
import { DossierDomiciliation } from '../types';
import { loadAll } from '../services/dossierService';
import {
  getCniStatus, getJustifStatus, getDossierDocStatus, countStatuses,
  formatDocStatus, buildRenewalEmail,
  type DocStatus,
} from '../services/docValidityService';
import {
  AlertOctagon, Shield, CheckCircle, HelpCircle, AlertTriangle,
  Mail, Loader2, Search, X, Copy, Check
} from 'lucide-react';

type Filter = 'all' | 'expired' | 'expiring_soon' | 'unknown' | 'valid';

const STATUS_STYLE: Record<DocStatus, { bg: string; text: string; border: string; icon: React.ElementType; label: string }> = {
  valid:          { bg: 'bg-emerald-500/10', text: 'text-emerald-400', border: 'border-emerald-500/30', icon: CheckCircle,  label: 'OK' },
  expiring_soon:  { bg: 'bg-amber-500/10',   text: 'text-amber-400',   border: 'border-amber-500/30',   icon: AlertTriangle, label: 'À relancer' },
  expired:        { bg: 'bg-rose-500/10',    text: 'text-rose-400',    border: 'border-rose-500/30',    icon: AlertOctagon,  label: 'Expiré' },
  unknown:        { bg: 'bg-slate-500/10',   text: 'text-slate-400',   border: 'border-slate-500/30',   icon: HelpCircle,    label: 'Date ?' },
};

const StatusBadge: React.FC<{ status: DocStatus; tooltip?: string }> = ({ status, tooltip }) => {
  const s = STATUS_STYLE[status];
  const Icon = s.icon;
  return (
    <span
      className={`inline-flex items-center gap-1 px-2 py-1 rounded-md text-[10px] font-bold border ${s.bg} ${s.text} ${s.border}`}
      title={tooltip}
    >
      <Icon className="w-3 h-3" />
      {s.label}
    </span>
  );
};

const DocValidityTracker: React.FC = () => {
  const [dossiers, setDossiers] = useState<DossierDomiciliation[]>([]);
  const [loading, setLoading] = useState(false);
  const [filter, setFilter] = useState<Filter>('all');
  const [searchTerm, setSearchTerm] = useState('');
  const [emailModal, setEmailModal] = useState<{ dossier: DossierDomiciliation; subject: string; body: string } | null>(null);
  const [copiedField, setCopiedField] = useState<'subject' | 'body' | null>(null);

  useEffect(() => {
    (async () => {
      setLoading(true);
      try {
        const { dossiers: fresh } = await loadAll();
        setDossiers(fresh);
      } catch (err) {
        console.error('Erreur chargement dossiers:', err);
      } finally {
        setLoading(false);
      }
    })();
  }, []);

  const counts = useMemo(() => countStatuses(dossiers), [dossiers]);

  const filtered = useMemo(() => {
    const term = searchTerm.toLowerCase();
    return dossiers.filter((d) => {
      const { worst } = getDossierDocStatus(d);
      if (filter !== 'all' && worst !== filter) return false;
      if (term && !`${d.raisonSociale} ${d.nomGerant}`.toLowerCase().includes(term)) return false;
      return true;
    });
  }, [dossiers, filter, searchTerm]);

  // Trie : les plus urgents en premier (expired > expiring_soon > unknown > valid)
  const sorted = useMemo(() => {
    const rank: Record<DocStatus, number> = { expired: 3, expiring_soon: 2, unknown: 1, valid: 0 };
    return [...filtered].sort((a, b) => rank[getDossierDocStatus(b).worst] - rank[getDossierDocStatus(a).worst]);
  }, [filtered]);

  const handleOpenEmail = (dossier: DossierDomiciliation) => {
    const email = buildRenewalEmail(dossier);
    if (!email) {
      alert('Aucun document à relancer pour ce client.');
      return;
    }
    setEmailModal({ dossier, ...email });
  };

  const handleCopy = async (field: 'subject' | 'body', value: string) => {
    try {
      await navigator.clipboard.writeText(value);
      setCopiedField(field);
      setTimeout(() => setCopiedField(null), 1500);
    } catch (err) {
      alert('Impossible de copier');
    }
  };

  const handleMailto = () => {
    if (!emailModal) return;
    const { dossier, subject, body } = emailModal;
    const to = dossier.email || '';
    const url = `mailto:${encodeURIComponent(to)}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`;
    window.open(url, '_blank');
  };

  return (
    <div className="max-w-6xl mx-auto space-y-6">
      {/* Header + stats */}
      <div className="bg-brand-light rounded-xl shadow-sm border border-slate-700 p-6">
        <div className="flex items-center justify-between mb-4">
          <h2 className="text-xl font-bold text-white flex items-center gap-2">
            <Shield className="w-5 h-5 text-brand-primary" />
            Contrôle Continu des Documents
          </h2>
          {loading && <Loader2 className="w-5 h-5 animate-spin text-brand-primary" />}
        </div>
        <p className="text-xs text-slate-400 mb-4">
          Suivi automatique de la validité des CNI (expiration) et des justificatifs de domicile (règle TRACFIN &lt; 3 mois).
          Alerte 60 jours avant expiration des CNI, 1 mois avant limite TRACFIN.
        </p>

        {/* Stat tiles cliquables = filtres */}
        <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
          {([
            { key: 'expired',       count: counts.expired,       ...STATUS_STYLE.expired },
            { key: 'expiring_soon', count: counts.expiring_soon, ...STATUS_STYLE.expiring_soon },
            { key: 'unknown',       count: counts.unknown,       ...STATUS_STYLE.unknown },
            { key: 'valid',         count: counts.valid,         ...STATUS_STYLE.valid },
          ] as const).map((t) => {
            const Icon = t.icon;
            const active = filter === t.key;
            return (
              <button
                key={t.key}
                onClick={() => setFilter(active ? 'all' : (t.key as Filter))}
                className={`text-left p-3 rounded-lg border transition ${t.bg} ${t.border} hover:scale-[1.02] ${active ? 'ring-2 ring-brand-primary' : ''}`}
              >
                <div className={`flex items-center gap-2 text-xs font-bold uppercase ${t.text}`}>
                  <Icon className="w-3.5 h-3.5" />
                  {t.label}
                </div>
                <div className="text-2xl font-black text-white mt-1">{t.count}</div>
              </button>
            );
          })}
        </div>
      </div>

      {/* Filtres secondaires */}
      <div className="flex flex-col md:flex-row items-stretch md:items-center gap-3">
        <div className="relative flex-1">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-slate-400" />
          <input
            type="text"
            placeholder="Rechercher par raison sociale ou gérant…"
            value={searchTerm}
            onChange={(e) => setSearchTerm(e.target.value)}
            className="w-full bg-brand-light border border-slate-700 text-white pl-10 pr-4 py-2 rounded-lg focus:outline-none focus:ring-2 focus:ring-brand-primary/50"
          />
        </div>
        <button
          onClick={() => { setFilter('all'); setSearchTerm(''); }}
          className="px-4 py-2 bg-brand-light border border-slate-700 text-slate-300 text-xs font-bold rounded-lg hover:text-white transition"
        >
          Réinitialiser
        </button>
      </div>

      {/* Tableau */}
      <div className="bg-brand-light rounded-xl border border-slate-700 overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead>
              <tr className="bg-brand-dark/50 text-[10px] font-bold uppercase tracking-widest text-slate-300">
                <th className="px-4 py-3">Client</th>
                <th className="px-4 py-3">CNI gérant</th>
                <th className="px-4 py-3">CNI BE</th>
                <th className="px-4 py-3">Justif. domicile</th>
                <th className="px-4 py-3 text-right">Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800">
              {sorted.length === 0 && (
                <tr>
                  <td colSpan={5} className="px-4 py-8 text-center text-slate-400 text-xs">
                    {loading ? 'Chargement…' : 'Aucun dossier correspondant au filtre.'}
                  </td>
                </tr>
              )}
              {sorted.map((d) => {
                const status = getDossierDocStatus(d);
                const hasIssue = status.worst === 'expired' || status.worst === 'expiring_soon';
                return (
                  <tr key={d.id} className="hover:bg-brand-dark/30 transition">
                    <td className="px-4 py-3">
                      <div className="font-bold text-white text-sm truncate max-w-[200px]">{d.raisonSociale}</div>
                      <div className="text-[10px] text-slate-400">{d.prenomGerant} {d.nomGerant}</div>
                    </td>
                    <td className="px-4 py-3">
                      <StatusBadge status={status.cniGerant} tooltip={formatDocStatus('cniGerant', d.docsMeta?.cniGerant)} />
                    </td>
                    <td className="px-4 py-3">
                      <StatusBadge status={status.cniBeneficiaires} tooltip={formatDocStatus('cniBeneficiaires', d.docsMeta?.cniBeneficiaires)} />
                    </td>
                    <td className="px-4 py-3">
                      <StatusBadge status={status.justifDomicileGerant} tooltip={formatDocStatus('justifDomicileGerant', d.docsMeta?.justifDomicileGerant)} />
                    </td>
                    <td className="px-4 py-3 text-right">
                      {hasIssue ? (
                        <button
                          onClick={() => handleOpenEmail(d)}
                          className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-brand-primary text-brand-dark text-[11px] font-bold rounded-md hover:scale-105 transition"
                        >
                          <Mail className="w-3.5 h-3.5" />
                          Relancer
                        </button>
                      ) : (
                        <span className="text-[10px] text-slate-500">—</span>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>

      {/* Modal email de relance */}
      {emailModal && (
        <div className="fixed inset-0 z-[100] flex items-center justify-center p-4 bg-brand-dark/90 backdrop-blur-sm" onClick={() => setEmailModal(null)}>
          <div className="bg-brand-light border border-slate-700 rounded-2xl max-w-2xl w-full max-h-[90vh] overflow-hidden shadow-2xl flex flex-col" onClick={(e) => e.stopPropagation()}>
            <div className="p-5 border-b border-slate-800 flex items-center justify-between">
              <div className="flex items-center gap-3">
                <Mail className="w-5 h-5 text-brand-primary" />
                <div>
                  <h3 className="text-lg font-black text-white">Mail de relance</h3>
                  <p className="text-[10px] text-slate-400 truncate">
                    → {emailModal.dossier.email || 'Pas d\'email'} · {emailModal.dossier.raisonSociale}
                  </p>
                </div>
              </div>
              <button onClick={() => setEmailModal(null)} className="p-2 hover:bg-slate-800 rounded-lg">
                <X className="w-5 h-5 text-slate-400" />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto p-5 space-y-4">
              <div>
                <div className="flex justify-between items-center mb-1">
                  <label className="text-xs font-bold uppercase tracking-widest text-slate-300">Objet</label>
                  <button onClick={() => handleCopy('subject', emailModal.subject)} className="text-xs text-slate-400 hover:text-brand-primary flex items-center gap-1">
                    {copiedField === 'subject' ? <><Check className="w-3 h-3" /> Copié</> : <><Copy className="w-3 h-3" /> Copier</>}
                  </button>
                </div>
                <input
                  type="text"
                  value={emailModal.subject}
                  onChange={(e) => setEmailModal({ ...emailModal, subject: e.target.value })}
                  className="w-full bg-brand-dark border border-slate-700 text-white px-3 py-2 rounded-md text-sm"
                />
              </div>
              <div>
                <div className="flex justify-between items-center mb-1">
                  <label className="text-xs font-bold uppercase tracking-widest text-slate-300">Corps</label>
                  <button onClick={() => handleCopy('body', emailModal.body)} className="text-xs text-slate-400 hover:text-brand-primary flex items-center gap-1">
                    {copiedField === 'body' ? <><Check className="w-3 h-3" /> Copié</> : <><Copy className="w-3 h-3" /> Copier</>}
                  </button>
                </div>
                <textarea
                  value={emailModal.body}
                  onChange={(e) => setEmailModal({ ...emailModal, body: e.target.value })}
                  rows={14}
                  className="w-full bg-brand-dark border border-slate-700 text-white px-3 py-2 rounded-md text-sm font-mono text-xs"
                />
              </div>
              <p className="text-[10px] text-amber-400/80 italic">
                ⚠ Le manager envoie manuellement. Clic "Ouvrir dans mon client mail" ouvre ton Gmail/Outlook par défaut avec le contenu pré-rempli.
              </p>
            </div>

            <div className="p-4 border-t border-slate-800 flex justify-end gap-3">
              <button
                onClick={() => setEmailModal(null)}
                className="px-4 py-2 bg-slate-800 text-slate-200 rounded-lg text-sm font-bold hover:bg-slate-700 transition"
              >
                Fermer
              </button>
              <button
                onClick={handleMailto}
                disabled={!emailModal.dossier.email}
                className="px-5 py-2 bg-brand-primary text-brand-dark rounded-lg text-sm font-black hover:scale-105 transition disabled:opacity-50"
                title={!emailModal.dossier.email ? 'Pas d\'email client renseigné' : ''}
              >
                Ouvrir dans mon client mail
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

export default DocValidityTracker;
