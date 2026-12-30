/** Lets tabs tell each other that the data changed, so that all of them show the same. */

let channel: BroadcastChannel | null = null;
/** One for the whole tab: a channel does not get its own messages back. */
const getChannel = () => (channel ??= new BroadcastChannel('homebench:data'));

export function announceDataChange(): void {
  getChannel().postMessage('changed');
}

/** Calls `listener` after another tab changed the data. Returns a function that ends this. */
export function onDataChange(listener: () => void): () => void {
  const source = getChannel();
  source.addEventListener('message', listener);
  return () => source.removeEventListener('message', listener);
}
