/* FlipPulse — adaptateurs par site.
   Chaque adaptateur décrit où trouver les annonces dans la page.
   Syntaxe des sélecteurs : "css" (texte de l'élément) ou "css@attribut" (ex. "a[title]@title").
   Un sélecteur vide devant @ vise la carte elle-même (ex. "@title").
   Les sites évoluent : si une carte n'est plus détectée, ajuste le sélecteur ici
   ou ajoute un site personnalisé dans la page d'options. */
(function (root) {
  'use strict';
  const FP = (root.FP = root.FP || {});

  FP.ADAPTERS = [
    {
      id: 'vinted',
      name: 'Vinted',
      hostRe: /(^|\.)vinted\.[a-z.]+$/i,
      currency: 'EUR',
      extraCostPct: 0,          // Vinted : protection acheteur déjà affichée à part, on garde le prix de l'article
      extraFixed: 0,
      defaultShipping: 4,       // port moyen d'un petit colis, à ajuster
      priceKind: 'fixed',
      targets: [
        {
          card: 'div[data-testid="item-card"], div[data-testid="grid-item"], div.feed-grid__item, [class*="ItemCard"]',
          title: ['a[title]@title', 'img[alt]@alt', '[data-testid$="--description-title"]', '[data-testid$="--title-text"]'],
          price: ['[data-testid$="--price-text"]', '[class*="price"]'],
          link: ['a[href*="/items/"]@href']
        },
        {
          path: /\/items\/\d+/,
          single: true,
          card: 'main',
          title: ['h1', '[data-testid="item-page-summary-plugin"] h1'],
          price: ['[data-testid="item-price"] p', '[data-testid="item-price"]'],
          mountAfter: '[data-testid="item-price"]'
        }
      ]
    },
    {
      id: 'leboncoin',
      name: 'Leboncoin',
      hostRe: /(^|\.)leboncoin\.fr$/i,
      currency: 'EUR',
      extraCostPct: 0,
      extraFixed: 0,
      defaultShipping: 0,       // remise en main propre par défaut
      priceKind: 'fixed',
      targets: [
        {
          card: 'article[data-test-id="ad"], a[data-test-id="ad"], [data-test-id="adcard"], [data-qa-id="aditem_container"]',
          title: ['[data-qa-id="aditem_title"]', 'p[data-test-id="adcard-title"]', '[data-test-id="adcard-title"]', 'a[title]@title', 'img[alt]@alt'],
          price: ['[data-qa-id="aditem_price"]', '[data-test-id="price"]', '[data-test-id="price-value"]'],
          link: ['a[href*="/ad/"]@href', 'a[href*="/c/"]@href']
        },
        {
          path: /\/ad\//,
          single: true,
          card: 'main',
          title: ['h1'],
          price: ['[data-qa-id="adview_price"]', '[data-test-id="price"]'],
          mountAfter: '[data-qa-id="adview_price"], [data-test-id="price"]'
        }
      ]
    },
    {
      id: 'ebay',
      name: 'eBay',
      hostRe: /(^|\.)ebay\.[a-z.]+$/i,
      currency: 'EUR',
      extraCostPct: 0,
      extraFixed: 0,
      defaultShipping: null,    // eBay affiche souvent le port : lu dans la carte si présent
      priceKind: 'fixed',
      bidRe: /ench[eè]re/i,
      skipUrl: /LH_Sold=1|LH_Complete=1/i,   // ne pas annoter les pages de ventes terminées
      targets: [
        {
          card: 'li.s-item, li.s-card, div.s-item, div.s-card',
          title: ['.s-item__title', '.s-card__title', '[role="heading"]', 'h3'],
          price: ['.s-item__price', '.s-card__price', '[class*="PRICE"]'],
          link: ['a.s-item__link@href', 'a[href*="/itm/"]@href']
        },
        {
          path: /\/itm\//,
          single: true,
          card: 'main, #mainContent',
          title: ['h1.x-item-title__mainTitle', 'h1'],
          price: ['.x-price-primary', '[data-testid="x-price-primary"]'],
          mountAfter: '.x-price-primary, [data-testid="x-price-primary"]'
        }
      ]
    },
    {
      id: 'catawiki',
      name: 'Catawiki',
      hostRe: /(^|\.)catawiki\.[a-z.]+$/i,
      currency: 'EUR',
      extraCostPct: 9,          // frais acheteur estimés : 9 % + 3 € (à vérifier sur le site)
      extraFixed: 3,
      defaultShipping: 15,
      priceKind: 'bid',         // le prix affiché est l'enchère en cours, pas le prix final
      targets: [
        {
          card: 'article:has(a[href*="/l/"]), [data-test="lot-card"], li[data-test="lot-card"]',
          title: ['a[href*="/l/"]@title', 'img[alt]@alt', 'h2, h3'],
          price: ['[data-test="bid-price"]', '[data-test="current-bid"], [class*="price"]'],
          link: ['a[href*="/l/"]@href']
        }
      ]
    },
    {
      id: 'jauce',
      name: 'Jauce',
      hostRe: /(^|\.)jauce\.com$/i,
      currency: 'JPY',
      extraCostPct: 20,         // TVA d'import + frais de service, estimation
      extraFixed: 0,
      defaultShipping: 25,
      priceKind: 'bid',
      // Site ancien en tableaux : on cible les lignes de tableau contenant un
      // lien d'enchère + un prix en yens, avec repli sur la détection auto.
      targets: [
        {
          // Jauce : grille en tableaux, chaque listing est une CELLULE
          // (image + lien titre + « Bid: X yen » + « Time left »).
          // innermost = ne garder que les cellules de listing les plus
          // internes, pas les cellules de mise en page qui les englobent.
          card: 'table td, table th',
          innermost: true,
          require: 'a[href*="auction"], a[href*="bid.php"], a[href*="item.php"]',
          title: ['a[title]@title', 'img[alt]@alt', 'a[href*="auction"]', 'a[href*="bid.php"]', 'a[href*="item.php"]'],
          titleReject: /\bbid\b|\bbids\b|time left|yen|jpy|shipping|bid now|current/i,
          price: ['b', 'font', '[class*="price"]'],
          link: ['a[href*="auction"]@href', 'a[href*="bid.php"]@href', 'a[href*="item.php"]@href']
        },
        {
          card: 'div[class*="item"], div[class*="auction"], div[class*="product"], li[class*="item"]',
          title: ['h3', 'h2', 'h4', 'img[alt]@alt', 'a[title]@title', 'a'],
          titleReject: /\bbid\b|\bbids\b|time left|yen|jpy|shipping|bid now|current/i,
          price: ['[class*="price"]', 'b', 'td'],
          link: ['a@href']
        },
        {
          path: /auction|bid\.php|item\.php/i,
          single: true,
          card: 'main, body',
          title: ['h1', 'h2', '[class*="title"]'],
          price: ['[class*="price"]', 'td', 'b'],
          mountAfter: 'h1'
        }
      ]
    }
  ];

  if (typeof module !== 'undefined' && module.exports) module.exports = FP;
})(typeof globalThis !== 'undefined' ? globalThis : this);
