const mobileFigure = document.querySelector('.phone');
const mobileImage = mobileFigure.querySelector('img');
const steps = [...mobileFigure.querySelectorAll('button')];

for (const step of steps) {
  step.addEventListener('click', () => {
    mobileImage.src = `assets/${step.dataset.picture}`;
    mobileImage.alt = step.dataset.description;
    for (const button of steps) button.setAttribute('aria-pressed', String(button === step));
  });
}
