import { PlayerRuntime } from '../src/player/PlayerRuntime';

const canvas = document.getElementById('renderCanvas') as HTMLCanvasElement;
const loading = document.getElementById('loading') as HTMLDivElement;
const errorBox = document.getElementById('err') as HTMLDivElement;

const player = new PlayerRuntime();
void player.start({
  canvas,
  sceneUrl: './scene.json',
  onStatus: (message) => {
    if (message) {
      loading.textContent = message;
      loading.classList.remove('hidden');
    } else {
      loading.classList.add('hidden');
    }
  },
  onError: (message) => {
    errorBox.textContent = message;
    errorBox.style.display = 'block';
    loading.classList.add('hidden');
  },
});

window.addEventListener('resize', () => player['engine']?.resize());
