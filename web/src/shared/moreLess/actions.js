const feel = (wish) => ({ store, id, event }) => {
  event.stopPropagation();
  void store.feel(id, wish);
};

export const moreLessActions = {
  more: feel('more'),
  less: feel('less'),
  'feel-reason': ({ store, el, id }) => void store.feel(id, el.dataset.wish, el.dataset.reason),
  'show-hidden'({ store, id, event }) {
    event.stopPropagation();
    void store.showHidden(id);
  },
  'forget-felt': ({ store, id }) => void store.forgetFelt(id),
};
