import {
  DEFAULT_SETTINGS,
  VIDEO_PROMPT_OPTIONS,
  IMAGE_PROMPT_OPTIONS,
  isConcatOption,
  stripConcatOption,
} from '../../config/constants.js';
import { findMentionedItems, stripFileExtension } from '../../core/mentions.js';

export const HANDLES = {
  prompt: 'prompt',
  image: 'image',
  imageOut: 'imageOut',
  extend: 'extend',
  components: 'components',
};

export const ALLOWED_CONNECTIONS = {
  [HANDLES.prompt]: [HANDLES.prompt],
  [HANDLES.image]: [HANDLES.image, HANDLES.components],
  [HANDLES.imageOut]: [HANDLES.image, HANDLES.components],
  [HANDLES.extend]: [HANDLES.components, HANDLES.image],
};

export const NODE_PORTS = {
  prompt: { inputs: [], outputs: [HANDLES.prompt] },
  image: { inputs: [], outputs: [HANDLES.image] },
  generateImage: { inputs: [HANDLES.prompt, HANDLES.image], outputs: [HANDLES.imageOut] },
  generateVideo: { inputs: [HANDLES.prompt, HANDLES.components], outputs: [HANDLES.extend] },
};

export const COMPONENT_MODES = ['frames', 'components'];

export function isExtendEdge(edge) {
  return edge.sourceHandle === HANDLES.extend && edge.targetHandle === HANDLES.components;
}

export function splitPrompts(text) {
  return String(text || '')
    .split(/\n\s*\n/)
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
}

const byPosition = (a, b) => a.position.y - b.position.y || a.position.x - b.position.x;

function getConnectedSources(nodeId, targetHandle, nodeMap, edges) {
  return edges
    .filter((e) => e.target === nodeId && e.targetHandle === targetHandle)
    .map((e) => nodeMap.get(e.source))
    .filter(Boolean)
    .sort(byPosition);
}

export function getPromptsForNode(nodeId, nodeMap, edges) {
  return getConnectedSources(nodeId, HANDLES.prompt, nodeMap, edges).flatMap((n) =>
    splitPrompts(n.data?.text)
  );
}

export function getCharactersForNode(nodeId, nodeMap, edges) {
  const sources = [
    ...getConnectedSources(nodeId, HANDLES.image, nodeMap, edges),
    ...getConnectedSources(nodeId, HANDLES.components, nodeMap, edges),
  ];
  return [...new Set(sources.flatMap((n) => (n.type === 'image' ? n.data?.characters ?? [] : [])))];
}

export function computeAutoLabels(nodes, edges) {
  const nodeMap = new Map(nodes.map((n) => [n.id, n]));
  const labels = new Map();
  for (const n of nodes) {
    if (n.type !== 'generateImage' && n.type !== 'generateVideo') continue;
    const prefix = n.type === 'generateImage' ? 'image' : 'video';
    const [first] = getPromptsForNode(n.id, nodeMap, edges);
    labels.set(n.id, first ? `${prefix}_${first.split(/\s+/).slice(0, 10).join(' ')}` : '');
  }
  return labels;
}

export function getChainRoot(nodeId, edges) {
  const prevByTarget = new Map(edges.filter(isExtendEdge).map((e) => [e.target, e.source]));
  let cur = nodeId;
  const seen = new Set([nodeId]);
  let prev = prevByTarget.get(cur);
  while (prev && !seen.has(prev)) {
    seen.add(prev);
    cur = prev;
    prev = prevByTarget.get(cur);
  }
  return cur;
}

function getPromptOptionForNode(nodeData, index, total, fallback) {
  const chosen = nodeData?.promptOptions?.[index] ?? fallback;
  return index === total - 1 ? stripConcatOption(chosen) : chosen;
}

function pickImagesForPrompt(pool, promptText, maxCount, offset, autoByName) {
  if (autoByName) {
    return maxCount > 0
      ? findMentionedItems(promptText, pool, (img) => stripFileExtension(img.name)).slice(0, maxCount)
      : [];
  }
  if (pool.length === 0 || maxCount <= 0) return [];
  const picked = [];
  for (let i = 0; i < Math.min(maxCount, pool.length); i++) {
    picked.push(pool[(offset + i) % pool.length]);
  }
  return picked;
}

export const lastFrameKey = (nodeId) => `${nodeId}#lastFrame`;

export function compileWorkflow(nodes, edges, settings = DEFAULT_SETTINGS, producedMedia = new Map(), singleRun = null) {
  const issues = [];
  const groups = [];
  const imagesByPrompt = new Map();
  const nodeMap = new Map(nodes.map((n) => [n.id, n]));

  const isGenerator = (n) => n.type === 'generateImage' || n.type === 'generateVideo';
  const getImageEdges = (nodeId) =>
    edges
      .filter(
        (e) =>
          e.target === nodeId &&
          (e.targetHandle === HANDLES.image || e.targetHandle === HANDLES.components) &&
          !isExtendEdge(e)
      )
      .map((e) => ({ node: nodeMap.get(e.source), lastFrame: e.sourceHandle === HANDLES.extend }))
      .filter((x) => Boolean(x.node))
      .sort((a, b) => byPosition(a.node, b.node));

  const mediaPoolCache = new Map();
  const getMediaPool = (nodeId) => {
    if (mediaPoolCache.has(nodeId)) return mediaPoolCache.get(nodeId);
    const pool = getImageEdges(nodeId).flatMap(({ node, lastFrame }) => {
      if (!isGenerator(node)) return node.data?.images || [];
      const key = lastFrame ? lastFrameKey(node.id) : node.id;
      if (producedMedia.has(key)) return producedMedia.get(key);
      const count = getPromptsForNode(node.id, nodeMap, edges).length;
      return Array.from({ length: count }, (_, idx) => ({
        id: `pending-${key}-${idx}`,
        name: lastFrame ? `last_frame_${idx + 1}.png` : `image_${node.id}_${idx + 1}.png`,
        base64: '',
      }));
    });
    mediaPoolCache.set(nodeId, pool);
    return pool;
  };

  const resolveChars = (nodeId, promptText) => {
    const allChars = getCharactersForNode(nodeId, nodeMap, edges);
    const filtered = settings.enableCharacterControl
      ? findMentionedItems(promptText, allChars, (c) => c)
      : allChars;
    return filtered.length > 0 ? { characters: filtered } : {};
  };

  const getDeps = (nodeIds) => [
    ...new Set(
      nodeIds.flatMap((id) =>
        getImageEdges(id)
          .map((x) => x.node)
          .filter(isGenerator)
          .map((n) => n.id)
      )
    ),
  ];

  const autoCharImages = Boolean(settings.autoAddCharacterImages);
  const sharedPayloadProps = (hasConcat, outCount) => ({
    aspectRatio: settings.aspectRatio,
    outputCount: hasConcat ? 1 : Math.max(1, outCount || 1),
    concurrentPrompts: hasConcat ? 1 : settings.concurrentPrompts,
    promptDelaySecondsMin: settings.promptDelaySecondsMin,
    promptDelaySecondsMax: settings.promptDelaySecondsMax,
    maxRetries: settings.maxRetries,
    fromWorkflow: true,
    autoChangeFileName: settings.autoChangeFileName,
    folderName: settings.folderName,
    automationZoom: settings.automationZoom ?? 0.5,
  });

  const stripImgs = (imgs) => imgs.map((i) => ({ id: i.id, base64: i.base64, name: i.name }));

  // 1. Generate Image nodes
  const imageNodes = nodes
    .filter((n) => n.type === 'generateImage' && (!singleRun || n.id === singleRun.nodeId))
    .sort(byPosition);

  for (const node of imageNodes) {
    const prompts = getPromptsForNode(node.id, nodeMap, edges);
    const pool = getMediaPool(node.id);
    if (prompts.length === 0) {
      issues.push({
        key: 'noPrompt',
        severity: 'error',
        nodeId: node.id,
        message: `"${node.data?.label || 'Generate Image'}" has no prompt connected.`,
      });
      continue;
    }

    const mode = pool.length > 0 ? 'imageToImage' : 'textToImage';
    const maxPer = Math.min(10, Math.max(1, node.data?.imagesPerPrompt || 1));
    const defaultImgOpt = settings.defaultImageOption || IMAGE_PROMPT_OPTIONS[0].value;
    const concatFlags = prompts.map((_, i) =>
      isConcatOption(getPromptOptionForNode(node.data, i, prompts.length, defaultImgOpt))
    );
    const hasConcat = concatFlags.some(Boolean);

    const perPromptImgs = prompts
      .map((p, i) =>
        mode !== 'imageToImage' || (i > 0 && concatFlags[i - 1])
          ? []
          : pickImagesForPrompt(pool, p, maxPer, i * maxPer, autoCharImages)
      )
      .map(stripImgs);

    imagesByPrompt.set(node.id, perPromptImgs);

    const payloads = prompts.map((p, i) => ({
      prompt: p,
      mode,
      ...(mode === 'imageToImage' ? { images: perPromptImgs[i] } : {}),
      ...resolveChars(node.id, p),
      ...sharedPayloadProps(hasConcat, settings.outputCount),
      model: settings.imageModel,
      promptIndex: i + 1,
      autoDownloadResourceQuality: settings.autoDownloadImageQuality,
      isConcat: concatFlags[i],
    }));

    groups.push({
      nodeIds: [node.id],
      mode,
      payloads,
      payloadNodeIds: payloads.map(() => node.id),
      hasConcat,
      dependsOn: getDeps([node.id]),
    });
  }

  // 2. Generate Video chains
  const videoNodes = nodes.filter((n) => n.type === 'generateVideo');
  const nextBySource = new Map();
  const chainedTargets = new Set();
  for (const e of edges) {
    if (isExtendEdge(e)) {
      nextBySource.set(e.source, e.target);
      chainedTargets.add(e.target);
    }
  }

  const visitedVideos = new Set();
  const singleTarget = singleRun ? nodeMap.get(singleRun.nodeId) : null;
  const roots = singleRun
    ? singleTarget?.type === 'generateVideo'
      ? [singleTarget]
      : []
    : videoNodes.filter((n) => !chainedTargets.has(n.id)).sort(byPosition);

  for (const root of roots) {
    const chain = [];
    let cur = root;
    while (cur && !visitedVideos.has(cur.id)) {
      visitedVideos.add(cur.id);
      chain.push(cur);
      const nextId = singleRun ? undefined : nextBySource.get(cur.id);
      cur = nextId ? nodeMap.get(nextId) : undefined;
    }

    const headNode = nodeMap.get(getChainRoot(root.id, edges)) ?? root;
    const videoMode = COMPONENT_MODES.includes(headNode.data?.videoMode)
      ? headNode.data.videoMode
      : 'frames';
    const mode =
      getMediaPool(headNode.id).length === 0
        ? 'textToVideo'
        : videoMode === 'components'
        ? 'componentsToVideo'
        : 'imageToVideo';

    const maxPer =
      videoMode === 'components'
        ? settings.componentsToVideoMaxImagesPerPrompt || 1
        : settings.imageToVideoMaxImagesPerPrompt || 1;
    const defaultVidOpt = settings.defaultVideoOption || VIDEO_PROMPT_OPTIONS[5].value;

    const entries = [];
    let chainError = false;
    chain.forEach((vNode, chainIdx) => {
      const prompts = getPromptsForNode(vNode.id, nodeMap, edges);
      if (prompts.length === 0) {
        issues.push({
          key: 'noPrompt',
          severity: 'error',
          nodeId: vNode.id,
          message: `"${vNode.data?.label || 'Generate Video'}" has no prompt connected.`,
        });
        chainError = true;
        return;
      }
      if (mode === 'textToVideo' && chainIdx > 0 && getMediaPool(vNode.id).length > 0) {
        issues.push({
          key: 'chainImagesIgnored',
          severity: 'warning',
          nodeId: vNode.id,
          message: `"${vNode.data?.label || 'Generate Video'}": images are ignored because the chain starts in Text to Video mode.`,
        });
      }
      prompts.forEach((p, pIdx) => {
        const isLastInNode = pIdx === prompts.length - 1;
        const isLastInChain = chainIdx === chain.length - 1;
        const opt = getPromptOptionForNode(vNode.data, pIdx, prompts.length, defaultVidOpt);
        const concat = isConcatOption(opt) || (isLastInNode && !isLastInChain);
        entries.push({
          prompt: p,
          node: vNode,
          idxInNode: pIdx,
          option: opt,
          isConcat: concat,
          afterConcat: entries.length > 0 && entries[entries.length - 1].isConcat,
        });
      });
    });

    if (chainError) continue;

    const hasConcat = entries.some((e) => e.isConcat);
    const payloads = [];
    let missingChainImages = false;
    const useAutoName = autoCharImages && mode === 'componentsToVideo';
    const sequentialFrames = mode === 'imageToVideo' && maxPer > 1;
    const frameTracker = new Map();

    const takeSequentialFrames = (nId, count) => {
      const curState = frameTracker.get(nId) ?? { needed: 0, prompts: 0 };
      frameTracker.set(nId, { needed: curState.needed + count, prompts: curState.prompts + 1 });
      return getMediaPool(nId).slice(curState.needed, curState.needed + count);
    };

    entries.forEach((entry, idx) => {
      let imgs = [];
      let effectiveMode = mode;
      const prevFrame = singleRun?.previousFrame;

      if (prevFrame && idx === 0) {
        if (mode === 'textToVideo') effectiveMode = 'imageToVideo';
        const extra =
          mode === 'textToVideo'
            ? []
            : sequentialFrames
            ? takeSequentialFrames(entry.node.id, maxPer - 1)
            : pickImagesForPrompt(getMediaPool(entry.node.id), entry.prompt, maxPer - 1, 0, useAutoName);
        imgs = [prevFrame, ...extra];
      } else if (mode !== 'textToVideo') {
        const needed = entry.afterConcat ? (mode === 'imageToVideo' && maxPer > 1 ? 1 : 0) : maxPer;
        imgs = sequentialFrames
          ? takeSequentialFrames(entry.node.id, needed)
          : pickImagesForPrompt(
              getMediaPool(entry.node.id),
              entry.prompt,
              needed,
              entry.idxInNode * maxPer,
              useAutoName
            );
        if (!useAutoName && needed > 0 && imgs.length === 0) {
          missingChainImages = true;
        }
      }

      const cleanImgs = stripImgs(imgs);
      imagesByPrompt.set(entry.node.id, [...(imagesByPrompt.get(entry.node.id) ?? []), cleanImgs]);

      payloads.push({
        prompt: entry.prompt,
        mode: effectiveMode,
        ...(effectiveMode !== 'textToVideo' ? { images: cleanImgs } : {}),
        ...resolveChars(entry.node.id, entry.prompt),
        ...sharedPayloadProps(hasConcat, settings.outputCount),
        model: settings.model,
        videoOption: entry.isConcat
          ? isConcatOption(entry.option)
            ? entry.option
            : `${entry.option}-concat`
          : stripConcatOption(entry.option),
        promptIndex: idx + 1,
        autoDownloadResourceQuality: settings.autoDownloadVideoQuality,
        isConcat: entry.isConcat,
      });
    });

    const badFrameNode = chain.find(
      (n) => (frameTracker.get(n.id)?.needed ?? 0) > getMediaPool(n.id).length
    );
    if (badFrameNode) {
      const info = frameTracker.get(badFrameNode.id);
      issues.push({
        key: 'notEnoughFrames',
        severity: 'error',
        nodeId: badFrameNode.id,
        message: `"${badFrameNode.data?.label || 'Generate Video'}": need ${info.needed} frame(s) for ${info.prompts} prompt(s), only ${getMediaPool(badFrameNode.id).length} connected.`,
      });
      continue;
    }

    if (missingChainImages) {
      issues.push({
        key: 'chainMissingImages',
        severity: 'error',
        nodeId: root.id,
        message: `"${root.data?.label || 'Generate Video'}": every prompt in an image/components chain needs an image.`,
      });
      continue;
    }

    groups.push({
      nodeIds: chain.map((n) => n.id),
      mode,
      payloads,
      payloadNodeIds: entries.map((e) => e.node.id),
      hasConcat,
      dependsOn: getDeps(chain.map((n) => n.id)),
    });
  }

  if (singleRun) {
    return {
      groups,
      issues,
      totalPrompts: groups.reduce((acc, g) => acc + g.payloads.length, 0),
      imagesByPrompt,
    };
  }

  // 3. Cycle & Orphan Validation
  const groupByNode = new Map(groups.flatMap((g) => g.nodeIds.map((id) => [id, g])));
  const depGroups = (g) => g.dependsOn.map((id) => groupByNode.get(id)).filter(Boolean);
  const cyclicGroups = new Set();

  for (const g of groups) {
    const stack = depGroups(g);
    const visited = new Set();
    while (stack.length > 0) {
      const cur = stack.pop();
      if (cur === g) {
        cyclicGroups.add(g);
        break;
      }
      if (!visited.has(cur)) {
        visited.add(cur);
        stack.push(...depGroups(cur));
      }
    }
  }

  for (const g of cyclicGroups) {
    const firstId = g.nodeIds[0];
    issues.push({
      key: 'imageCycle',
      severity: 'error',
      nodeId: firstId,
      message: `"${nodeMap.get(firstId)?.data?.label || 'Node'}" is part of a circular dependency loop.`,
    });
  }

  const validGroups = groups.filter((g) => !cyclicGroups.has(g));
  const cyclicIds = new Set([...cyclicGroups].flatMap((g) => g.nodeIds));
  const validIds = new Set(validGroups.flatMap((g) => g.nodeIds));

  for (const g of validGroups) {
    for (const depId of g.dependsOn) {
      if (!validIds.has(depId) && !cyclicIds.has(depId)) {
        issues.push({
          key: 'upstreamBroken',
          severity: 'error',
          nodeId: g.nodeIds[0],
          message: `"${nodeMap.get(g.nodeIds[0])?.data?.label || 'Node'}" depends on "${nodeMap.get(depId)?.data?.label || depId}", which has errors.`,
        });
      }
    }
  }

  for (const v of videoNodes) {
    if (!visitedVideos.has(v.id)) {
      issues.push({
        key: 'chainCycle',
        severity: 'error',
        nodeId: v.id,
        message: `"${v.data?.label || 'Generate Video'}" is in a video extension loop.`,
      });
    }
  }

  for (const n of nodes) {
    if ((n.type === 'prompt' || n.type === 'image') && !edges.some((e) => e.source === n.id)) {
      issues.push({
        key: 'unconnected',
        severity: 'warning',
        nodeId: n.id,
        message: `"${n.data?.label || n.type}" is not connected to any generator.`,
      });
    }
  }

  if (!nodes.some(isGenerator)) {
    issues.push({
      key: 'noGenerator',
      severity: 'error',
      nodeId: null,
      message: 'Add at least one Generate Image or Generate Video node.',
    });
  }

  return {
    groups: validGroups,
    issues,
    totalPrompts: validGroups.reduce((acc, g) => acc + g.payloads.length, 0),
    imagesByPrompt,
  };
}

export function createNodeInputSignature(nodes, edges, resultStampFn) {
  const nodeMap = new Map(nodes.map((n) => [n.id, n]));
  const memo = new Map();

  const compute = (nodeId, visiting = new Set()) => {
    if (memo.has(nodeId)) return memo.get(nodeId);
    const node = nodeMap.get(nodeId);
    if (!node || visiting.has(nodeId)) return '';
    visiting.add(nodeId);

    const { label: _lbl, ...restData } = node.data ?? {};
    const upstream = edges
      .filter((e) => e.target === nodeId && nodeMap.has(e.source))
      .map((e) => ({ edge: e, src: nodeMap.get(e.source) }))
      .sort(
        (a, b) =>
          byPosition(a.src, b.src) ||
          String(a.edge.targetHandle).localeCompare(String(b.edge.targetHandle))
      )
      .map(({ edge, src }) => {
        const handlePair = `${edge.sourceHandle}>${edge.targetHandle}`;
        if (src.type === 'prompt') return [handlePair, src.data?.text ?? ''];
        if (src.type === 'image') {
          return [handlePair, src.data?.sortBy ?? '', (src.data?.images ?? []).map((i) => i.id)];
        }
        return isExtendEdge(edge)
          ? [handlePair, compute(src.id, visiting)]
          : [handlePair, compute(src.id, visiting), resultStampFn(src.id)];
      });

    const json = JSON.stringify([node.type, restData, upstream]);
    let h1 = 0xdeadbeef;
    let h2 = 0x41c6ce57;
    for (let i = 0; i < json.length; i++) {
      const ch = json.charCodeAt(i);
      h1 = Math.imul(h1 ^ ch, 2654435761);
      h2 = Math.imul(h2 ^ ch, 1597334677);
    }
    h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
    h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
    const hash = (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36);
    memo.set(nodeId, hash);
    return hash;
  };

  return compute;
}
