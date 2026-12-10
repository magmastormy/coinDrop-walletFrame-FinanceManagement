import React, { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { motion, AnimatePresence, animate, useInView, useReducedMotion } from 'framer-motion';
import {
  Wallet,
  BarChart3,
  ArrowRight,
  TrendingUp,
  ShieldCheck,
  Sparkles,
  Target,
  CheckCircle2,
  ArrowUpRight,
  Sun,
  Moon,
  Plus,
  LayoutDashboard,
  Receipt,
  PiggyBank,
  Settings,
  Bell,
  Lock,
  Repeat,
  Coffee,
  Briefcase,
  ShoppingBag,
  Music
} from 'lucide-react';
import { useTheme } from '../theme/ThemeContext';
import './styles/landing.css';

const EASE_OUT = [0.22, 1, 0.36, 1];

// Navigation anchors
const navLinks = [
  { label: 'Features', href: '#features' },
  { label: 'How it works', href: '#how-it-works' },
  { label: 'Pricing', href: '#pricing' },
  { label: 'FAQ', href: '#faq' }
];

// Scrolling trust strip
const marqueeItems = [
  { icon: ShieldCheck, label: '256-bit encryption' },
  { icon: Sparkles, label: 'AI-powered insights' },
  { icon: Repeat, label: 'Real-time sync' },
  { icon: Target, label: 'Goal tracking' },
  { icon: Receipt, label: 'Bill reminders' },
  { icon: BarChart3, label: 'Predictive analytics' },
  { icon: Lock, label: 'Private by default' },
  { icon: PiggyBank, label: 'Smart budgets' }
];

// The figures in this file (users, money saved, rating, satisfaction, hours and dollars saved) are
// placeholders. Replace them with numbers you can back up, then set this to true to show them.
const SHOW_UNVERIFIED_CLAIMS = false;

// Social proof
const socialProof = [
  { value: 50000, suffix: '+', label: 'Active users' },
  { value: 12, prefix: '$', suffix: 'M+', label: 'Money saved' },
  { value: 4.9, decimals: 1, suffix: '/5', label: 'App rating' },
  { value: 98, suffix: '%', label: 'Satisfaction' }
];

// How it works
const steps = [
  {
    title: 'Set up your wallets',
    description: 'Add your cash, bank and card wallets in a minute. Everything lands in one secure, organised place.'
  },
  {
    title: 'Set budgets & goals',
    description: 'Create budgets that fit your life and goals that actually get funded, with gentle nudges along the way.'
  },
  {
    title: 'Let insights do the work',
    description: 'CoinDrop spots patterns, flags overspending early, and tells you exactly what to do next.'
  }
];

// Pricing tiers
const pricing = [
  {
    name: 'Starter',
    price: 'Free',
    features: [
      'Connect up to 3 accounts',
      'Basic budget tracking',
      'Monthly reports',
      'Email support'
    ],
    cta: 'Get Started Free',
    popular: false
  },
  {
    name: 'Pro',
    price: '$9.99',
    features: [
      'Unlimited account connections',
      'Advanced analytics',
      'AI-powered insights',
      'Priority support',
      'Custom budgets',
      'Bill tracking'
    ],
    cta: 'Start Free Trial',
    popular: true
  },
  {
    name: 'Family',
    price: '$19.99',
    features: [
      'Everything in Pro',
      'Up to 6 family members',
      'Family budget goals',
      'Shared expense tracking',
      'Dedicated account manager'
    ],
    cta: 'Start Free Trial',
    popular: false
  }
];

const faqs = [
  {
    q: 'Is my financial data safe?',
    a: 'Your data is protected with 256-bit encryption in transit and at rest, and it is never sold or shared. You stay in control and can disconnect an account or delete your data at any time.'
  },
  {
    q: 'Can I really start for free?',
    a: 'Yes. The Starter plan is free forever with up to 3 connected accounts and basic budget tracking. Upgrade to Pro or Family only when you need more.'
  },
  {
    q: 'How do the AI-powered insights work?',
    a: 'CoinDrop looks at your spending patterns, upcoming bills and goals to surface plain-language suggestions, like where you are likely to overspend this month and how much you can safely put toward a goal.'
  },
  {
    q: 'Can I cancel or change plans anytime?',
    a: 'Absolutely. Upgrade, downgrade or cancel whenever you like from your account settings. There are no lock-in contracts.'
  },
  {
    q: 'Does the Family plan share everything?',
    a: 'You decide. Family members get their own private view, and you choose which budgets, goals and expenses are shared across the household.'
  }
];

const transactions = [
  { icon: Briefcase, name: 'Salary', meta: 'Today', amount: '+$4,500.00', income: true },
  { icon: ShoppingBag, name: 'Groceries', meta: 'Yesterday', amount: '-$86.40' },
  { icon: Coffee, name: 'Blue Bottle', meta: 'Yesterday', amount: '-$6.50' },
  { icon: Music, name: 'Spotify', meta: 'Mon', amount: '-$9.99' }
];

const footerColumns = [
  {
    title: 'Product',
    links: [
      { label: 'Features', href: '#features' },
      { label: 'How it works', href: '#how-it-works' },
      { label: 'Pricing', href: '#pricing' }
    ]
  },
  {
    title: 'Company',
    links: [
      { label: 'FAQ', href: '#faq' },
      { label: 'Support', href: '#' },
      { label: 'Contact', href: '#' }
    ]
  },
  {
    title: 'Legal',
    links: [
      { label: 'Privacy', href: '#' },
      { label: 'Terms', href: '#' },
      { label: 'Security', href: '#' }
    ]
  }
];

// Scroll-triggered fade/slide in
const Reveal = ({ children, delay = 0, y = 32, className = '' }) => {
  const reduce = useReducedMotion();
  return (
    <motion.div
      className={className}
      initial={reduce ? false : { opacity: 0, y }}
      whileInView={{ opacity: 1, y: 0 }}
      viewport={{ once: true, margin: '-80px' }}
      transition={{ duration: 0.8, delay, ease: EASE_OUT }}
    >
      {children}
    </motion.div>
  );
};

// Number that counts up when it scrolls into view
const CountUp = ({ value, prefix = '', suffix = '', decimals = 0 }) => {
  const ref = useRef(null);
  const inView = useInView(ref, { once: true, margin: '-40px' });
  const reduce = useReducedMotion();
  const [display, setDisplay] = useState(reduce ? value : 0);

  useEffect(() => {
    if (!inView || reduce) {
      setDisplay(value);
      return undefined;
    }
    const controls = animate(0, value, {
      duration: 1.8,
      ease: EASE_OUT,
      onUpdate: (latest) => setDisplay(latest)
    });
    return () => controls.stop();
  }, [inView, value, reduce]);

  return (
    <span ref={ref}>
      {prefix}
      {display.toLocaleString('en-US', {
        minimumFractionDigits: decimals,
        maximumFractionDigits: decimals
      })}
      {suffix}
    </span>
  );
};

// Card with a cursor-tracking spotlight
const SpotlightCard = ({ children, className = '' }) => {
  const handleMove = (e) => {
    const rect = e.currentTarget.getBoundingClientRect();
    e.currentTarget.style.setProperty('--mx', `${e.clientX - rect.left}px`);
    e.currentTarget.style.setProperty('--my', `${e.clientY - rect.top}px`);
  };

  return (
    <div className={`lp-card ${className}`} onMouseMove={handleMove}>
      {children}
    </div>
  );
};

const FaqItem = ({ item, open, onToggle, id }) => (
  <div className={`lp-faq-item ${open ? 'is-open' : ''}`}>
    <h3>
      <button
        type="button"
        className="lp-faq-q"
        aria-expanded={open}
        aria-controls={`${id}-panel`}
        id={`${id}-button`}
        onClick={onToggle}
      >
        {item.q}
        <Plus className="w-5 h-5" />
      </button>
    </h3>
    <AnimatePresence initial={false}>
      {open && (
        <motion.div
          id={`${id}-panel`}
          role="region"
          aria-labelledby={`${id}-button`}
          className="lp-faq-a"
          initial={{ height: 0, opacity: 0 }}
          animate={{ height: 'auto', opacity: 1 }}
          exit={{ height: 0, opacity: 0 }}
          transition={{ duration: 0.3, ease: EASE_OUT }}
        >
          <p>{item.a}</p>
        </motion.div>
      )}
    </AnimatePresence>
  </div>
);

const Home = () => {
  const navigate = useNavigate();
  const { isDarkMode, toggleTheme } = useTheme();
  const reduce = useReducedMotion();
  const scrollRef = useRef(null);
  const [scrolled, setScrolled] = useState(false);
  const [openFaq, setOpenFaq] = useState(0);

  // The landing page is its own scroll container (app shell is overflow:hidden)
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return undefined;
    const onScroll = () => setScrolled(el.scrollTop > 24);
    onScroll();
    el.addEventListener('scroll', onScroll, { passive: true });
    return () => el.removeEventListener('scroll', onScroll);
  }, []);

  return (
    <div className="lp" ref={scrollRef}>
      <a href="#main-content" className="lp-skip">Skip to main content</a>

      {/* Navigation */}
      <header className={`lp-nav ${scrolled ? 'is-scrolled' : ''}`}>
        <div className="lp-nav-inner">
          <a href="#top" className="lp-logo" aria-label="CoinDrop home">
            <span className="lp-logo-mark">
              <Wallet className="w-[18px] h-[18px]" strokeWidth={2} />
            </span>
            CoinDrop
          </a>

          <nav className="lp-nav-links" aria-label="Primary">
            {navLinks.map((link) => (
              <a key={link.href} href={link.href}>{link.label}</a>
            ))}
          </nav>

          <div className="lp-nav-actions">
            <button
              type="button"
              className="lp-theme"
              onClick={toggleTheme}
              aria-label={isDarkMode ? 'Switch to light mode' : 'Switch to dark mode'}
            >
              {isDarkMode ? <Sun className="w-[18px] h-[18px]" /> : <Moon className="w-[18px] h-[18px]" />}
            </button>
            <button type="button" className="lp-btn lp-btn-plain lp-login" onClick={() => navigate('/login')}>
              Log in
            </button>
            <button type="button" className="lp-btn lp-btn-primary" onClick={() => navigate('/register')}>
              Get started
              <ArrowRight className="w-4 h-4 lp-arrow" />
            </button>
          </div>
        </div>
      </header>

      <main id="main-content">
        {/* Hero */}
        <section className="lp-hero" id="top">
          <div className="lp-aurora lp-aurora-a" aria-hidden="true" />
          <div className="lp-aurora lp-aurora-b" aria-hidden="true" />

          <div className="lp-wrap">
            <div className="lp-hero-copy">
              <motion.h1
                className="lp-h1"
                initial={reduce ? false : { opacity: 0, y: 28 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{ delay: 0.1, duration: 0.9, ease: EASE_OUT }}
              >
                Your money,{' '}
                <span className="lp-accent">finally in focus.</span>
              </motion.h1>

              <motion.p
                className="lp-lead"
                initial={reduce ? false : { opacity: 0, y: 20 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{ delay: 0.22, duration: 0.9, ease: EASE_OUT }}
              >
                Smart budgeting, seamless tracking, and AI-powered insights&mdash;all in one beautiful
                platform. Take a clearer, calmer look at where your money goes.
              </motion.p>

              <motion.div
                initial={reduce ? false : { opacity: 0, y: 20 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{ delay: 0.34, duration: 0.9, ease: EASE_OUT }}
              >
                <div className="lp-cta-row">
                  <button type="button" className="lp-btn lp-btn-primary lp-btn-lg" onClick={() => navigate('/register')}>
                    Start free today
                    <ArrowRight className="w-[18px] h-[18px] lp-arrow" />
                  </button>
                  <a href="#how-it-works" className="lp-btn lp-btn-ghost lp-btn-lg">
                    See how it works
                  </a>
                </div>
                <div className="lp-fine">
                  <span><CheckCircle2 className="w-4 h-4" /> Free forever plan</span>
                  <span><CheckCircle2 className="w-4 h-4" /> No credit card required</span>
                  <span><CheckCircle2 className="w-4 h-4" /> Set up in 60 seconds</span>
                </div>
              </motion.div>
            </div>

            {/* Product mockup */}
            <motion.div
              className="lp-stage"
              initial={reduce ? false : { opacity: 0, y: 60 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ delay: 0.45, duration: 1.1, ease: EASE_OUT }}
            >
              <div className="lp-window" aria-hidden="true">
                <div className="lp-window-bar">
                  <span className="lp-dot" />
                  <span className="lp-dot" />
                  <span className="lp-dot" />
                  <span className="lp-url">app.coindrop.com/dashboard</span>
                </div>

                <div className="lp-window-body">
                  <div className="lp-side">
                    <span className="lp-side-ico active"><LayoutDashboard className="w-5 h-5" /></span>
                    <span className="lp-side-ico"><Wallet className="w-5 h-5" /></span>
                    <span className="lp-side-ico"><BarChart3 className="w-5 h-5" /></span>
                    <span className="lp-side-ico"><Target className="w-5 h-5" /></span>
                    <span className="lp-side-ico" style={{ marginTop: 'auto' }}><Settings className="w-5 h-5" /></span>
                  </div>

                  <div>
                    <div className="lp-panel">
                      <div className="lp-label">Total balance</div>
                      <div className="lp-balance">
                        $24,847.50
                        <span className="lp-delta"><ArrowUpRight className="w-3 h-3" /> 12.5%</span>
                      </div>
                      <svg className="lp-chart" viewBox="0 0 520 150" preserveAspectRatio="none">
                        <defs>
                          <linearGradient id="lpArea" x1="0" y1="0" x2="0" y2="1">
                            <stop offset="0%" stopColor="#6f8dff" stopOpacity="0.45" />
                            <stop offset="100%" stopColor="#6f8dff" stopOpacity="0" />
                          </linearGradient>
                          <linearGradient id="lpLine" x1="0" y1="0" x2="1" y2="0">
                            <stop offset="0%" stopColor="#a9b9ff" />
                            <stop offset="100%" stopColor="#4edea3" />
                          </linearGradient>
                        </defs>
                        <path
                          d="M0 118 C40 110 60 80 100 88 C140 96 160 52 210 58 C260 64 270 100 320 78 C370 56 390 30 440 36 C480 40 500 18 520 12 L520 150 L0 150 Z"
                          fill="url(#lpArea)"
                        />
                        <path
                          d="M0 118 C40 110 60 80 100 88 C140 96 160 52 210 58 C260 64 270 100 320 78 C370 56 390 30 440 36 C480 40 500 18 520 12"
                          fill="none"
                          stroke="url(#lpLine)"
                          strokeWidth="3"
                          strokeLinecap="round"
                          vectorEffect="non-scaling-stroke"
                        />
                      </svg>
                    </div>

                    <div className="lp-mini-grid">
                      <div className="lp-mini">
                        <span className="lp-label">Income</span>
                        <b>$4,500</b>
                      </div>
                      <div className="lp-mini">
                        <span className="lp-label">Budget used</span>
                        <b>65%</b>
                        <div className="lp-bar"><i style={{ width: '65%' }} /></div>
                      </div>
                      <div className="lp-mini">
                        <span className="lp-label">Goals</span>
                        <b>3 / 5</b>
                        <div className="lp-bar"><i style={{ width: '60%' }} /></div>
                      </div>
                    </div>
                  </div>

                  <div className="lp-panel">
                    <div className="lp-tx-head">
                      <b style={{ fontSize: 14 }}>Recent activity</b>
                      <Bell className="w-4 h-4" style={{ color: 'var(--lp-faint)' }} />
                    </div>
                    {transactions.map((tx) => (
                      <div className="lp-tx" key={tx.name}>
                        <span className="lp-tx-ico"><tx.icon className="w-4 h-4" /></span>
                        <div className="lp-tx-meta">
                          <b>{tx.name}</b>
                          <span>{tx.meta}</span>
                        </div>
                        <span className={`lp-tx-amt ${tx.income ? 'in' : ''}`}>{tx.amount}</span>
                      </div>
                    ))}
                  </div>
                </div>
              </div>

              {!reduce && (
                <>
                  <motion.div
                    className="lp-float lp-float-a"
                    animate={{ y: [0, -10, 0] }}
                    transition={{ duration: 5, repeat: Infinity, ease: 'easeInOut' }}
                  >
                    <span className="lp-float-ico"><CheckCircle2 className="w-[18px] h-[18px]" /></span>
                    <span>
                      On track
                      <small>Groceries budget</small>
                    </span>
                  </motion.div>
                  <motion.div
                    className="lp-float lp-float-b"
                    animate={{ y: [0, 10, 0] }}
                    transition={{ duration: 6, repeat: Infinity, ease: 'easeInOut', delay: 0.8 }}
                  >
                    <span className="lp-float-ico"><Sparkles className="w-[18px] h-[18px]" /></span>
                    <span>
                      You saved $320
                      <small>vs. last month</small>
                    </span>
                  </motion.div>
                </>
              )}
            </motion.div>
          </div>

          {/* Trust marquee */}
          <div className="lp-marquee" aria-hidden="true">
            <div className="lp-marquee-track">
              {[...marqueeItems, ...marqueeItems].map((item, i) => (
                <span key={i}><item.icon className="w-[18px] h-[18px]" />{item.label}</span>
              ))}
            </div>
          </div>
        </section>

        {/* Features / bento */}
        <section className="lp-section" id="features">
          <div className="lp-wrap">
            <Reveal className="lp-head-center">
              <h2 className="lp-h2">Everything you need.<br /><span className="lp-accent">Nothing you don&apos;t.</span></h2>
              <p className="lp-sub">
                Experience the future of financial management with features designed to make your life easier and your finances healthier.
              </p>
            </Reveal>

            <div className="lp-bento">
              <Reveal className="lp-b-wide">
                <SpotlightCard className="h-full">
                  <span className="lp-ico"><Wallet className="w-5 h-5" strokeWidth={1.75} /></span>
                  <h3>Smart Wallet Management</h3>
                  <p>Keep all your wallets in one secure dashboard. Track spending, set budgets, and get AI-powered insights.</p>
                  <div className="lp-card-visual">
                    <div className="lp-bars" aria-hidden="true">
                      {[38, 62, 48, 80, 58, 92, 70, 100, 76, 88].map((h, i) => (
                        <motion.i
                          key={i}
                          style={{ height: `${h}%` }}
                          initial={reduce ? false : { scaleY: 0 }}
                          whileInView={{ scaleY: 1 }}
                          viewport={{ once: true }}
                          transition={{ delay: 0.2 + i * 0.05, duration: 0.7, ease: EASE_OUT }}
                        />
                      ))}
                    </div>
                  </div>
                  {SHOW_UNVERIFIED_CLAIMS && (
                    <span className="lp-benefit"><CheckCircle2 className="w-4 h-4" /> Save 15+ hours/month on financial management</span>
                  )}
                </SpotlightCard>
              </Reveal>

              <Reveal className="lp-b-narrow" delay={0.08}>
                <SpotlightCard className="h-full">
                  <span className="lp-ico"><ShieldCheck className="w-5 h-5" strokeWidth={1.75} /></span>
                  <h3>Bank-Level Security</h3>
                  <p>Your data is protected with 256-bit encryption and never shared.</p>
                  <div className="lp-card-visual">
                    <div className="lp-chips">
                      <span className="lp-chip"><Lock className="w-3.5 h-3.5" /> 256-bit</span>
                      <span className="lp-chip"><ShieldCheck className="w-3.5 h-3.5" /> Encrypted</span>
                      <span className="lp-chip"><CheckCircle2 className="w-3.5 h-3.5" /> Never shared</span>
                    </div>
                  </div>
                  {SHOW_UNVERIFIED_CLAIMS && (
                    <span className="lp-benefit"><CheckCircle2 className="w-4 h-4" /> Trusted by 50,000+ secure users</span>
                  )}
                </SpotlightCard>
              </Reveal>

              <Reveal className="lp-b-third" delay={0.04}>
                <SpotlightCard className="h-full">
                  <span className="lp-ico"><BarChart3 className="w-5 h-5" strokeWidth={1.75} /></span>
                  <h3>Advanced Analytics</h3>
                  <p>Visualize your financial health with interactive charts and predictive insights.</p>
                  <div className="lp-card-visual">
                    <div className="lp-chips">
                      <span className="lp-chip"><TrendingUp className="w-3.5 h-3.5" /> Spending trends</span>
                      <span className="lp-chip"><BarChart3 className="w-3.5 h-3.5" /> Category breakdown</span>
                      <span className="lp-chip"><Receipt className="w-3.5 h-3.5" /> Monthly reports</span>
                    </div>
                  </div>
                  {SHOW_UNVERIFIED_CLAIMS && (
                    <span className="lp-benefit"><TrendingUp className="w-4 h-4" /> Average users save $2,847 in first year</span>
                  )}
                </SpotlightCard>
              </Reveal>

              <Reveal className="lp-b-third" delay={0.1}>
                <SpotlightCard className="h-full">
                  <span className="lp-ico"><Sparkles className="w-5 h-5" strokeWidth={1.75} /></span>
                  <h3>AI Insights</h3>
                  <p>Plain-language guidance that tells you what to do next.</p>
                  <div className="lp-card-visual">
                    <div className="lp-ai">
                      <b>Heads up:</b> dining is trending 18% over budget. Trim $40 this week to stay on track.
                    </div>
                  </div>
                </SpotlightCard>
              </Reveal>

              <Reveal className="lp-b-third" delay={0.16}>
                <SpotlightCard className="h-full">
                  <span className="lp-ico"><Target className="w-5 h-5" strokeWidth={1.75} /></span>
                  <h3>Goals that get funded</h3>
                  <p>Set a target and watch your progress build.</p>
                  <div className="lp-card-visual" style={{ display: 'flex', alignItems: 'center', gap: 18 }}>
                    <div className="lp-ring" aria-hidden="true">
                      <svg width="112" height="112" viewBox="0 0 112 112">
                        <circle cx="56" cy="56" r="46" fill="none" stroke="var(--lp-line-strong)" strokeWidth="10" />
                        <motion.circle
                          cx="56"
                          cy="56"
                          r="46"
                          fill="none"
                          stroke="var(--lp-green)"
                          strokeWidth="10"
                          strokeLinecap="round"
                          strokeDasharray="289"
                          initial={{ strokeDashoffset: reduce ? 289 * 0.28 : 289 }}
                          whileInView={{ strokeDashoffset: 289 * 0.28 }}
                          viewport={{ once: true }}
                          transition={{ duration: 1.4, ease: EASE_OUT, delay: 0.2 }}
                        />
                      </svg>
                      <span>72%</span>
                    </div>
                    <div className="lp-label">Emergency fund<br />$7,200 of $10,000</div>
                  </div>
                </SpotlightCard>
              </Reveal>
            </div>
          </div>
        </section>

        {/* Stats */}
        {SHOW_UNVERIFIED_CLAIMS && (
          <section className="lp-wrap" aria-label="CoinDrop in numbers">
            <Reveal>
              <div className="lp-stats">
                {socialProof.map((stat) => (
                  <div className="lp-stat" key={stat.label}>
                    <div className="lp-stat-num lp-accent">
                      <CountUp {...stat} />
                    </div>
                    <div className="lp-stat-label">{stat.label}</div>
                  </div>
                ))}
              </div>
            </Reveal>
          </section>
        )}

        {/* How it works */}
        <section className="lp-section" id="how-it-works">
          <div className="lp-wrap">
            <Reveal className="lp-head-center">
              <h2 className="lp-h2">From sign-up to <span className="lp-accent">in control</span><br />in three steps.</h2>
            </Reveal>

            <div className="lp-steps">
              {steps.map((step, i) => (
                <Reveal key={step.title} delay={i * 0.1}>
                  <div className="lp-step h-full">
                    <div className="lp-step-num">0{i + 1}</div>
                    <h3>{step.title}</h3>
                    <p>{step.description}</p>
                  </div>
                </Reveal>
              ))}
            </div>
          </div>
        </section>

        {/* Pricing */}
        <section className="lp-section" id="pricing" style={{ paddingTop: 40 }}>
          <div className="lp-wrap">
            <Reveal className="lp-head-center">
              <h2 className="lp-h2">Simple, transparent <span className="lp-accent">pricing.</span></h2>
              <p className="lp-sub">Choose the plan that fits your needs. Start free, upgrade anytime.</p>
            </Reveal>

            <div className="lp-price-grid">
              {pricing.map((plan, i) => (
                <Reveal key={plan.name} delay={i * 0.1} className="h-full">
                  <div className={`lp-plan h-full ${plan.popular ? 'is-popular' : ''}`}>
                    {plan.popular && <span className="lp-badge">Most popular</span>}
                    <h3>{plan.name}</h3>
                    <div className="lp-price">
                      {plan.price}
                      {plan.price !== 'Free' && <small>/month</small>}
                    </div>
                    <ul>
                      {plan.features.map((feature) => (
                        <li key={feature}>
                          <CheckCircle2 className="w-[18px] h-[18px]" />
                          {feature}
                        </li>
                      ))}
                    </ul>
                    <button
                      type="button"
                      className={`lp-btn ${plan.popular ? 'lp-btn-primary' : 'lp-btn-ghost'}`}
                      onClick={() => navigate('/register')}
                    >
                      {plan.cta}
                    </button>
                  </div>
                </Reveal>
              ))}
            </div>
          </div>
        </section>

        {/* FAQ */}
        <section className="lp-section" id="faq" style={{ paddingTop: 40 }}>
          <div className="lp-wrap">
            <Reveal className="lp-head-center">
              <h2 className="lp-h2">Questions, <span className="lp-accent">answered.</span></h2>
            </Reveal>

            <Reveal>
              <div className="lp-faq">
                {faqs.map((item, i) => (
                  <FaqItem
                    key={item.q}
                    id={`faq-${i}`}
                    item={item}
                    open={openFaq === i}
                    onToggle={() => setOpenFaq(openFaq === i ? -1 : i)}
                  />
                ))}
              </div>
            </Reveal>
          </div>
        </section>

        {/* Final CTA */}
        <section className="lp-wrap">
          <Reveal>
            <div className="lp-cta">
              <h2>Ready to take control of your <span className="lp-accent">finances?</span></h2>
              <p>
                Start tracking your money in a few minutes.
                It&apos;s free and easy to get started.
              </p>
              <div className="lp-cta-row">
                <button type="button" className="lp-btn lp-btn-primary lp-btn-lg" onClick={() => navigate('/register')}>
                  Start your free trial
                  <ArrowRight className="w-[18px] h-[18px] lp-arrow" />
                </button>
                <button type="button" className="lp-btn lp-btn-ghost lp-btn-lg" onClick={() => navigate('/login')}>
                  Log in
                </button>
              </div>
            </div>
          </Reveal>
        </section>
      </main>

      {/* Footer */}
      <footer className="lp-footer">
        <div className="lp-wrap">
          <div className="lp-foot-grid">
            <div className="lp-foot-brand">
              <a href="#top" className="lp-logo" aria-label="CoinDrop home">
                <span className="lp-logo-mark"><Wallet className="w-[18px] h-[18px]" strokeWidth={2} /></span>
                CoinDrop
              </a>
              <p>Smart budgeting, seamless tracking, and intelligent insights, all in one place.</p>
            </div>
            {footerColumns.map((col) => (
              <div className="lp-foot-col" key={col.title}>
                <h4>{col.title}</h4>
                <ul>
                  {col.links.map((link) => (
                    <li key={link.label}><a href={link.href}>{link.label}</a></li>
                  ))}
                </ul>
              </div>
            ))}
          </div>
          <div className="lp-foot-base">
            <span>&copy; {new Date().getFullYear()} CoinDrop. All rights reserved.</span>
            <span>Built for people who want to master their money.</span>
          </div>
        </div>
      </footer>
    </div>
  );
};

export default Home;
