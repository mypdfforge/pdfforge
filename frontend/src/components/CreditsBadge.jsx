/**
 * CreditsBadge.jsx + PaywallModal.jsx
 * Shows remaining credits in the TopBar and paywall modal when credits run out.
 */
import React, { useState, useEffect } from 'react'
import { Zap, Check, CreditCard } from 'lucide-react'
import { getRemaining, FREE_DAILY, TOOL_COSTS, addBonusCredits } from '../utils/credits'

// ── Credits Badge (for TopBar) ────────────────────────────────────────
export function CreditsBadge({ toolId }) {
  const [remaining, setRemaining] = useState(getRemaining())

  useEffect(() => {
    const update = () => setRemaining(getRemaining())
    window.addEventListener('pdfforge:credits', update)
    return () => window.removeEventListener('pdfforge:credits', update)
  }, [])

  const cost    = TOOL_COSTS[toolId] ?? TOOL_COSTS.default
  const isLow   = remaining <= 2
  const isEmpty = remaining === 0

  return (
    <div style={{
      display: 'flex', alignItems: 'center', gap: '5px',
      padding: '4px 10px', borderRadius: '999px',
      background: isEmpty ? 'var(--tint-red)' : isLow ? 'var(--tint-gold)' : 'var(--tint-green)',
      border: `1px solid ${isEmpty ? 'var(--tint-red-border)' : isLow ? 'var(--tint-gold-border)' : 'var(--tint-green-border)'}`,
      fontSize: '12px', fontWeight: 600,
      color: isEmpty ? 'var(--red)' : isLow ? 'var(--gold)' : 'var(--green)',
    }}>
      <Zap size={12} aria-hidden="true" />
      <span>{remaining} credit{remaining !== 1 ? 's' : ''} left</span>
    </div>
  )
}

// ── Paywall Modal ─────────────────────────────────────────────────────
const PLANS = [
  {
    id:      'starter',
    label:   'Starter',
    price:   '$2.99',
    credits: 50,
    perks:   ['50 credits', 'Valid 30 days', 'All tools', 'Priority processing'],
    popular: false,
  },
  {
    id:      'pro',
    label:   'Pro',
    price:   '$7.99',
    credits: 200,
    perks:   ['200 credits', 'Valid 90 days', 'All tools', 'Priority processing', 'Batch processing'],
    popular: true,
  },
  {
    id:      'unlimited',
    label:   'Unlimited',
    price:   '$14.99',
    credits: 9999,
    perks:   ['Unlimited for 30 days', 'All tools', 'Fastest servers', 'API access'],
    popular: false,
  },
]

const fadeIn  = `@keyframes pwFadeIn{from{opacity:0}to{opacity:1}}`
const slideUp = `@keyframes pwSlideUp{from{opacity:0;transform:translateY(24px)}to{opacity:1;transform:translateY(0)}}`

export function PaywallModal({ onClose, reason }) {
  const [selected, setSelected] = useState('pro')

  // Demo purchase (no real payment yet: just adds credits)
  const handlePurchase = () => {
    const plan = PLANS.find(p => p.id === selected)
    if (!plan) return
    addBonusCredits(plan.credits === 9999 ? 9999 : plan.credits)
    window.dispatchEvent(new Event('pdfforge:credits'))
    onClose?.()
  }

  return (
    <div style={{
      position: 'fixed', inset: 0, zIndex: 9999,
      background: 'var(--scrim)', backdropFilter: 'blur(6px)',
      display: 'flex', alignItems: 'center', justifyContent: 'center',
      padding: '20px', animation: 'pwFadeIn 0.2s ease',
    }} onClick={e => { if (e.target === e.currentTarget) onClose?.() }}>
      <style>{fadeIn}{slideUp}</style>

      <div style={{
        background: 'var(--bg2)', border: 'none', boxShadow: 'var(--shadow-modal)',
        borderRadius: '20px', padding: '32px', maxWidth: '560px', width: '100%',
        animation: 'pwSlideUp 0.25s ease',
      }}>
        {/* Header */}
        <div style={{ textAlign: 'center', marginBottom: '24px' }}>
          <div style={{ display: 'inline-flex', alignItems: 'center', justifyContent: 'center', width: 44, height: 44, borderRadius: 'var(--radius-lg)', background: 'var(--tint-brand)', color: 'var(--brand)', marginBottom: '12px' }}>
            <Zap size={22} aria-hidden="true" />
          </div>
          <h2 style={{ fontSize: '22px', fontWeight: 700, color: 'var(--text)', marginBottom: '6px', textWrap: 'balance' }}>
            {reason || 'Daily free credits used up'}
          </h2>
          <p style={{ fontSize: '14px', color: 'var(--text3)' }}>
            Get more credits to keep working. Resets for free tomorrow at midnight.
          </p>
        </div>

        {/* Free reset notice */}
        <div style={{
          background: 'var(--tint-green)', border: '1px solid var(--tint-green-border)',
          borderRadius: '10px', padding: '10px 16px', marginBottom: '20px',
          display: 'flex', alignItems: 'center', gap: '8px',
        }}>
          <Check size={15} color="var(--green)" aria-hidden="true" />
          <span style={{ fontSize: '13px', color: 'var(--text2)' }}>
            Free plan: {FREE_DAILY} actions/day, resets every midnight with no signup needed.
          </span>
        </div>

        {/* Plans */}
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3,1fr)', gap: '10px', marginBottom: '20px' }}>
          {PLANS.map(plan => {
            const active = selected === plan.id
            return (
              <button
                type="button"
                key={plan.id}
                onClick={() => setSelected(plan.id)}
                style={{
                  borderRadius: '14px', padding: '16px 12px', cursor: 'pointer',
                  border: `2px solid ${active ? 'var(--brand)' : 'var(--border)'}`,
                  background: active ? 'var(--tint-brand-subtle)' : 'var(--bg3)',
                  transition: 'border-color 0.15s, background 0.15s', position: 'relative',
                  fontFamily: 'inherit', textAlign: 'center',
                }}
              >
                {plan.popular && (
                  <div style={{
                    position: 'absolute', top: '-10px', left: '50%', transform: 'translateX(-50%)',
                    background: 'var(--accent)',
                    fontSize: '11px', fontWeight: 600, color: 'var(--ink-on-accent)',
                    padding: '2px 10px', borderRadius: '999px', whiteSpace: 'nowrap',
                  }}>Popular</div>
                )}
                <div>
                  <div style={{ fontSize: '18px', fontWeight: 700, color: 'var(--text)' }}>{plan.price}</div>
                  <div style={{ fontSize: '12px', color: 'var(--text3)', marginBottom: '10px' }}>{plan.label}</div>
                  {plan.perks.slice(0, 3).map(p => (
                    <div key={p} style={{ fontSize: '11px', color: 'var(--text2)', marginBottom: '3px', display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '4px' }}>
                      <Check size={11} color="var(--green)" aria-hidden="true" /> {p}
                    </div>
                  ))}
                </div>
              </button>
            )
          })}
        </div>

        {/* CTA */}
        <button
          onClick={handlePurchase}
          className="btn btn-primary"
          style={{
            width: '100%', height: '44px', borderRadius: '12px',
            fontSize: '15px', fontWeight: 700, marginBottom: '10px',
            whiteSpace: 'nowrap',
          }}
        >
          Get {PLANS.find(p => p.id === selected)?.label} ({PLANS.find(p => p.id === selected)?.price})
        </button>

        <button
          onClick={onClose}
          className="btn btn-ghost"
          style={{
            width: '100%', height: '38px', borderRadius: '12px',
            fontSize: '13px', whiteSpace: 'nowrap',
          }}
        >Wait until tomorrow</button>

        <p style={{ fontSize: '11px', color: 'var(--text3)', textAlign: 'center', marginTop: '12px', display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '6px' }}>
          <CreditCard size={12} aria-hidden="true" />
          <span>Stripe integration coming soon. Clicking “Get” adds demo credits.</span>
        </p>
      </div>
    </div>
  )
}
