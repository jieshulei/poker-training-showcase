(() => {
  'use strict';

  const get = id => document.getElementById(id);
  const { root, nodes } = JSON.parse(get('demo-data').textContent);
  const positions = [[3, 3], [3, 4], [1, 4], [1, 3], [1, 2], [1, 1], [3, 1], [3, 2]];
  const labels = { fold: '弃牌', check: '过牌', call: '跟注', raise: '加注至' };
  const bb = value => `${value / 100} bb`;
  const node = (tag, className = '', label = '') => {
    const element = document.createElement(tag);
    element.className = className;
    element.textContent = label;
    return element;
  };

  function cards(values) {
    return values.map(value => {
      const suit = value.slice(-1);
      const card = node('span', `card${'♥♦'.includes(suit) ? ' red' : ''}`);
      card.append(node('span', 'rank', value.slice(0, -1)), node('span', 'suit', suit));
      return card;
    });
  }

  function actionLabel(action) {
    const name = action.action === '加注' ? '加注至' : action.action;
    return action.amount ? `${name} ${bb(action.amount)}` : name;
  }

  function renderSeats(hand, aggressor) {
    const seats = hand.seats.filter(seat => !seat.isHero).map((seat, index) => {
      const element = node(hand.terminal ? 'button' : 'div', 'seat');
      const [row, column] = positions[index];
      element.style.setProperty('--row', row);
      element.style.setProperty('--column', column);
      if (seat.isFolded) element.classList.add('is-folded');
      if (!hand.terminal && seat.name === aggressor?.actor) element.classList.add('sets-price');
      const avatar = node('span', 'avatar', String(index + 1));
      avatar.setAttribute('aria-hidden', 'true');
      const identity = `${seat.name} ${seat.position}`;
      const stack = seat.isFolded ? '已弃牌' : bb(seat.stack);
      element.append(avatar, node('strong', '', identity), node('small', '', stack));
      if (seat.bet) element.append(node('small', 'wager', `● ${bb(seat.bet)}`));
      if (hand.terminal) {
        const values = hand.reveals[seat.id];
        const revealed = node('span', 'cards');
        revealed.hidden = true;
        revealed.append(...cards(values));
        element.type = 'button';
        element.setAttribute('aria-label', `查看 ${seat.name} 的底牌`);
        element.setAttribute('aria-pressed', 'false');
        element.addEventListener('click', () => {
          revealed.hidden = !revealed.hidden;
          element.setAttribute('aria-pressed', String(!revealed.hidden));
          element.setAttribute('aria-label', revealed.hidden ? `查看 ${seat.name} 的底牌` : `收起 ${seat.name} 的底牌，${values.join('、')}`);
          get('announce').textContent = revealed.hidden ? `已收起 ${seat.name} 的底牌` : `${seat.name} 的底牌是 ${values.join('、')}`;
        });
        element.append(revealed);
      }
      return element;
    });
    get('seats').replaceChildren(...seats);
  }

  function move(label, callback, primary = false) {
    const button = node('button', `move${primary ? ' primary' : ''}`, label);
    button.type = 'button';
    button.addEventListener('click', callback);
    return button;
  }

  function openReview(steps) {
    const entries = steps.map(step => {
      const item = node('li');
      const priced = step.to_call ? `，需补 ${bb(step.to_call)}，跟注门槛 ${step.pot_odds_pct}%` : '';
      item.append(node('strong', '', `${step.street} · ${step.position} · ${step.action}`));
      item.append(document.createTextNode(`。当时底池 ${bb(step.pot)}${priced}。`));
      return item;
    });
    get('review-list').replaceChildren(...entries);
    get('review').hidden = false;
    get('review-title').focus();
  }

  function render(index, focus = false) {
    const hand = nodes[index];
    const hero = hand.seats.find(seat => seat.id === hand.hero_id);
    const aggressor = [...hand.actions].reverse().find(action => action.street === hand.street && ['加注', '下注'].includes(action.action));
    get('street').textContent = hand.terminal ? '本手结束' : hand.street;
    get('pot').textContent = bb(hand.result?.pot ?? hand.pot);
    get('board').replaceChildren(...cards(hand.community_cards));
    get('hero-cards').replaceChildren(...cards(hand.hero_cards));
    get('hero-position').textContent = `你 · ${hero.position}${hero.isDealer ? ' · 庄家' : ''}`;
    get('hero-stack').textContent = `剩余 ${bb(hero.stack)}`;
    get('review').hidden = true;
    get('reveal-hint').hidden = !hand.terminal;
    get('announce').textContent = '';
    renderSeats(hand, aggressor);
    get('action-log').replaceChildren(...hand.actions.map(action =>
      node('li', '', `${action.street} · ${action.position ?? ''} ${action.actor} · ${actionLabel(action)}`),
    ));

    if (hand.terminal) {
      const { hero_net: net, winners, reason } = hand.result;
      get('turn').textContent = net === 0 ? '本手净变化 0 bb' : `你净${net > 0 ? '赢' : '亏'} ${bb(Math.abs(net))}`;
      get('price').textContent = `${hero.isFolded ? '你已弃牌 · ' : ''}${reason === 'showdown' ? '摊牌' : '弃牌结算'} · ${winners.join('、')} 获得底池`;
      get('moves').replaceChildren(move('复盘这手', () => openReview(hand.review), true), move('重打一手', () => render(root, true)));
    } else {
      const call = hand.choices.find(choice => choice.action === 'call');
      get('turn').textContent = '轮到你';
      get('price').textContent = call ? `需补 ${bb(call.amount)}` : '当前无需补筹码';
      const controls = hand.choices.map(({ action, amount, next }) =>
        move(`${labels[action]}${amount ? ` ${bb(amount)}` : ''}`, () => render(next, true), ['check', 'call'].includes(action)),
      );
      get('moves').replaceChildren(...controls);
    }
    if (focus) get('turn').focus({ preventScroll: true });
  }

  render(root);
})();
