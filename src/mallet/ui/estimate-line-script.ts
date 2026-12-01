export const ESTIMATE_LINE_SCRIPT = `for(const editor of document.querySelectorAll('[data-estimate-editor]')) {
 const lines = editor.querySelector('[data-estimate-lines]');
 const addButtons = editor.querySelectorAll('[data-add-line]');
 let nextIndex = lines.childElementCount;
 const refresh = () => {
  for(const control of editor.querySelectorAll('[data-estimate-controls]')) control.hidden = false;
  for(const button of lines.querySelectorAll('[data-remove-line]')) button.disabled = lines.childElementCount === 1;
  for(const button of addButtons) button.disabled = lines.childElementCount >= 100;
 };
 for(const button of addButtons) button.addEventListener('click', () => {
  const template = editor.querySelector('template[data-line-template="'+button.dataset.addLine+'"]');
  const row = template.content.firstElementChild.cloneNode(true);
  const index = nextIndex++;
  for(const field of row.querySelectorAll('[name]')) {
   if(field.name === 'estimateLine') field.value = index;
   else field.name += ':'+index;
  }
  lines.append(row);
  refresh();
  row.querySelector('input[type="text"]').focus();
 });
 lines.addEventListener('click', event => {
  const button = event.target.closest('[data-remove-line]');
  if(!button || button.disabled) return;
  const row = button.closest('fieldset');
  const adjacent = row.nextElementSibling || row.previousElementSibling;
  row.remove();
  refresh();
  adjacent.querySelector('input[type="text"]').focus();
 });
 refresh();
}`;
