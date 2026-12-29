/** File inputs outside the drawn page, so that the choice arrives however long the picker stays open. */
export function createFilePickers(store) {
  const snapshot = createPicker((file) => void store.importSnapshotFile(file));
  const layout = createPicker((file) => {
    if (store.getState().canCustomizeLayout) void store.reviewCustomizationFile(file);
  });
  return {
    snapshot,
    layout,
    remove() {
      snapshot.remove();
      layout.remove();
    },
  };
}

function createPicker(onFile) {
  const input = Object.assign(document.createElement('input'), { type: 'file', accept: '.json,application/json', hidden: true, tabIndex: -1 });
  input.setAttribute('aria-hidden', 'true');
  input.addEventListener('change', () => {
    const [file] = input.files;
    input.value = '';
    if (file) onFile(file);
  });
  document.body.append(input);
  return input;
}
