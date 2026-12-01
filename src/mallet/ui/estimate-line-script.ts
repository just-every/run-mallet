export const ESTIMATE_LINE_SCRIPT = `for(const editor of document.querySelectorAll('[data-estimate-editor]')) {
 const lines = editor.querySelector('[data-estimate-lines]');
 const addButtons = editor.querySelectorAll('[data-add-line]');
 const profile = editor.closest('form').querySelector('[name="rateProfileSource"]');
 let nextIndex = lines.childElementCount;
 const updateRates = () => {
  const rate = profile?.selectedOptions[0]?.dataset.rate;
  for(const input of lines.querySelectorAll('[data-labor-rate]')) {
   if(rate !== undefined) {
    if(!input.readOnly) input.dataset.enteredRate = input.value;
    input.value = rate;
    input.readOnly = true;
   } else if(input.readOnly) {
    input.value = input.dataset.enteredRate;
    input.readOnly = false;
   }
  }
 };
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
  updateRates();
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
 profile?.addEventListener('change', updateRates);
 updateRates();
 refresh();
}`;
