<script>
  // A profile's picture, round — or, without one, its initial on a colour of its own per name (the avatar palette), so several
  // such profiles are told apart at a glance from the sofa. The caller gives the size and the letter's. The name always stands
  // beside or below it, so it is hidden from the TV's Audio Guidance, which would read the name twice.
  import { initialColor, userImageUrl } from '../utils.js';

  let { user, class: klass = 'w-14 h-14', letter = 'text-2xl' } = $props();
  const url = $derived(userImageUrl(user));
  let failed = $state.raw(null);   // the address that did not load: the initial instead of a broken picture
</script>

<div class={['rounded-full overflow-hidden shrink-0', klass]} aria-hidden="true">
  {#if url && url !== failed}
    <img src={url} alt="" class="w-full h-full object-cover" onerror={() => failed = url}/>
  {:else}
    <div class="w-full h-full flex items-center justify-center" style="background-color: {initialColor(user?.Name)}">
      <span class="{letter} font-bold text-white">{[...(user?.Name || '')][0]}</span>
    </div>
  {/if}
</div>
