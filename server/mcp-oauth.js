const returnLink = document.querySelector('#oauth-return');
if (returnLink) window.location.replace(returnLink.href);

const form = document.querySelector('#oauth-consent-form');
if (form) {
  const all = document.querySelector('#oauth-all');
  const choices = [...form.querySelectorAll('input[name="workspace_id"]')];
  let submitting = false;
  function update() {
    for (const choice of choices) choice.disabled = all.checked;
    all.setCustomValidity('');
  }
  all.addEventListener('change', update);
  for (const choice of choices) choice.addEventListener('change', () => all.setCustomValidity(''));
  form.addEventListener('submit', event => {
    if (submitting) { event.preventDefault(); return; }
    if (event.submitter?.value === 'allow' && !all.checked && !choices.some(choice => choice.checked)) {
      event.preventDefault();
      all.setCustomValidity('请至少选择一个工作区，或选择全部可访问工作区。');
      all.reportValidity();
      return;
    }
    submitting = true;
    form.setAttribute('aria-busy', 'true');
    // Keep the submitter enabled so its decision remains in the native POST.
    for (const button of form.querySelectorAll('button')) button.setAttribute('aria-disabled', 'true');
    if (event.submitter) event.submitter.textContent = event.submitter.value === 'allow' ? '正在连接…' : '正在返回…';
  });
  update();
}
