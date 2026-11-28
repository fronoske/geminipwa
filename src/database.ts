// @ts-nocheck -- Enable after application state and persisted record types are defined.
// Bundled into the generated index.html from this TypeScript source.
const dbUtils = {
            _initPromise: null,

            async openDB() {
                if (state.db) {
                    try {
                        const tx = state.db.transaction([SETTINGS_STORE], 'readonly');
                        tx.abort();
                        return state.db;
                    } catch (e) {
                        state.db = null;
                    }
                }

                if (this._initPromise) return this._initPromise;

                this._initPromise = new Promise((resolve, reject) => {
                    const request = indexedDB.open(DB_NAME, DB_VERSION);

                    request.onerror = (event) => {
                        this._initPromise = null;
                        reject(`IndexedDBエラー: ${event.target.error}`);
                    };

                    request.onsuccess = (event) => {
                        state.db = event.target.result;
                        state.db.onclose = () => {
                            state.db = null;
                        };
                        state.db.onversionchange = () => {
                            if (state.db) { state.db.close(); state.db = null; }
                            uiUtils.showCustomAlert("アプリの新しいバージョンが利用可能です。データを保護するため、ページをリロードしてください。")
                                .then(() => window.location.reload());
                        };
                        state.db.onerror = (event) => {
                            console.error(`IndexedDBの予期せぬエラー: ${event.target.error}`);
                        };
                        this._initPromise = null;
                        resolve(state.db);
                    };

                    request.onupgradeneeded = (event) => {
                        const db = event.target.result;
                        if (!db.objectStoreNames.contains(SETTINGS_STORE)) {
                            db.createObjectStore(SETTINGS_STORE, { keyPath: 'key' });
                        }
                        if (!db.objectStoreNames.contains(LOREBOOKS_STORE)) {
                            db.createObjectStore(LOREBOOKS_STORE, { keyPath: 'id' });
                        }
                        if (!db.objectStoreNames.contains(INITIAL_PROMPTS_STORE)) {
                            db.createObjectStore(INITIAL_PROMPTS_STORE, { keyPath: 'id' });
                        }
                        let chatStore;
                        if (!db.objectStoreNames.contains(CHATS_STORE)) {
                            chatStore = db.createObjectStore(CHATS_STORE, { keyPath: 'id', autoIncrement: true });
                        } else {
                            chatStore = event.target.transaction.objectStore(CHATS_STORE);
                        }
                        if (chatStore && !chatStore.indexNames.contains(CHAT_UPDATEDAT_INDEX)) {
                            chatStore.createIndex(CHAT_UPDATEDAT_INDEX, 'updatedAt', { unique: false });
                        }
                        if (chatStore && !chatStore.indexNames.contains(CHAT_CREATEDAT_INDEX)) {
                            chatStore.createIndex(CHAT_CREATEDAT_INDEX, 'createdAt', { unique: false });
                        }
                    };
                });
                return this._initPromise;
            },

            _getStore(storeName, mode = 'readonly') {
                if (!state.db) throw new Error("データベースが開かれていません");
                try {
                    const transaction = state.db.transaction([storeName], mode);
                    return transaction.objectStore(storeName);
                } catch (e) {
                    state.db = null;
                    throw new Error("データベース接続エラーが発生しました。もう一度操作してください。");
                }
            },

            async saveSetting(key, value) {
                await this.openDB();
                return new Promise((resolve, reject) => {
                    try {
                        const store = this._getStore(SETTINGS_STORE, 'readwrite');
                        const request = store.put({ key, value });
                        request.onsuccess = () => resolve();
                        request.onerror = (event) => reject(`設定 ${key} の保存エラー: ${event.target.error}`);
                    } catch (error) {
                        reject(error);
                    }
                });
            },

            async loadSettings() {
                await this.openDB();
                return new Promise((resolve, reject) => {
                    try {
                        const store = this._getStore(SETTINGS_STORE);
                        const request = store.getAll();
                        request.onsuccess = async (event) => {
                            const settingsArray = event.target.result;
                            const loadedSettings = {};
                            settingsArray.forEach(item => { loadedSettings[item.key] = item.value; });

                            const defaultSettings = { ...state.settings };
                            state.settings = { ...defaultSettings };

                            if (loadedSettings.hasOwnProperty('darkMode') && !loadedSettings.hasOwnProperty('theme')) {
                                state.settings.theme = loadedSettings.darkMode === true ? 'dark' : 'light';
                            }

                            const oldGlobalParams = ['temperature', 'maxTokens', 'topP', 'presencePenalty', 'frequencyPenalty', 'systemPrompt', 'enableSystemPromptDefault'];
                            const oldGlobalAdvanced = ['streamingOutput', 'streamingSpeed'];
                            const providerPrefixes = ['gemini', 'deepSeek', 'claude', 'openai', 'openrouter', 'xai', 'llmaggregator'];

                            if (loadedSettings.commonDummyUser === undefined && loadedSettings.dummyUser !== undefined) {
                                loadedSettings.commonDummyUser = loadedSettings.dummyUser;
                            }
                            if (loadedSettings.enableCommonDummyUser === undefined && loadedSettings.enableDummyUser !== undefined) {
                                loadedSettings.enableCommonDummyUser = loadedSettings.enableDummyUser;
                            }
                            const legacyDummyModelPrefix = {
                                gemini: 'gemini',
                                deepseek: 'deepSeek',
                                claude: 'claude',
                                openai: 'openai',
                                openrouter: 'openrouter',
                                xai: 'xai',
                                llmaggregator: 'llmAggregator',
                            }[loadedSettings.apiProvider];
                            const migrateLegacyDummyModelSetting = (newKey, globalKey, providerSuffix) => {
                                if (loadedSettings[newKey] !== undefined) return;
                                const providerKey = legacyDummyModelPrefix
                                    ? `${legacyDummyModelPrefix}${providerSuffix}`
                                    : null;
                                if (providerKey && loadedSettings[providerKey] !== undefined) {
                                    loadedSettings[newKey] = loadedSettings[providerKey];
                                } else if (loadedSettings[globalKey] !== undefined) {
                                    loadedSettings[newKey] = loadedSettings[globalKey];
                                }
                            };
                            migrateLegacyDummyModelSetting('commonDummyModel', 'dummyModel', 'DummyModel');
                            migrateLegacyDummyModelSetting('enableCommonDummyModel', 'enableDummyModel', 'EnableDummyModel');
                            migrateLegacyDummyModelSetting('concatCommonDummyModel', 'concatDummyModel', 'ConcatDummyModel');

                            oldGlobalParams.forEach(param => {
                                if (loadedSettings.hasOwnProperty(param)) {
                                    providerPrefixes.forEach(prefix => {
                                        const newKey = prefix + param.charAt(0).toUpperCase() + param.slice(1);
                                        if (state.settings.hasOwnProperty(newKey) && !loadedSettings.hasOwnProperty(newKey)) {
                                            state.settings[newKey] = loadedSettings[param];
                                        }
                                    });
                                }
                            });
                            oldGlobalAdvanced.forEach(advParam => {
                                if (loadedSettings.hasOwnProperty(advParam)) {
                                    providerPrefixes.forEach(prefix => {
                                        const newKey = prefix + advParam.charAt(0).toUpperCase() + advParam.slice(1);
                                        if (state.settings.hasOwnProperty(newKey) && !loadedSettings.hasOwnProperty(newKey)) {
                                            state.settings[newKey] = loadedSettings[advParam];
                                        }
                                    });
                                }
                            });

                            if (loadedSettings.hasOwnProperty('includeThoughts') && !loadedSettings.hasOwnProperty('geminiIncludeThoughts')) state.settings.geminiIncludeThoughts = loadedSettings.includeThoughts;
                            if (loadedSettings.hasOwnProperty('expandThoughtsByDefault') && !loadedSettings.hasOwnProperty('geminiExpandThoughtsByDefault')) state.settings.geminiExpandThoughtsByDefault = loadedSettings.expandThoughtsByDefault;
                            if (loadedSettings.hasOwnProperty('pseudoStreaming') && !loadedSettings.hasOwnProperty('geminiPseudoStreaming')) state.settings.geminiPseudoStreaming = loadedSettings.pseudoStreaming;
                            if (loadedSettings.hasOwnProperty('enableGrounding') && !loadedSettings.hasOwnProperty('geminiEnableGrounding')) state.settings.geminiEnableGrounding = loadedSettings.enableGrounding;
                            if (loadedSettings.hasOwnProperty('includeDeepSeekThoughts') && !loadedSettings.hasOwnProperty('deepSeekIncludeDeepSeekThoughts')) state.settings.deepSeekIncludeDeepSeekThoughts = loadedSettings.includeDeepSeekThoughts;
                            if (loadedSettings.hasOwnProperty('expandDeepSeekThoughtsByDefault') && !loadedSettings.hasOwnProperty('deepSeekExpandThoughtsByDefault')) state.settings.deepSeekExpandThoughtsByDefault = loadedSettings.expandDeepSeekThoughtsByDefault;

                            let backends = loadedSettings.llmaggregatorBackends || [];
                            if (backends.length === 0 && loadedSettings.llmAggregatorApiBackend) {
                                backends.push({
                                    id: `migrated-backend-${Date.now()}`,
                                    label: 'デフォルトURL',
                                    url: loadedSettings.llmAggregatorApiBackend,
                                    isActive: true,
                                    apiKeys: [],
                                    activeApiKeyIndex: -1
                                });
                            }
                            if (backends.length > 0) {
                                const firstBackend = backends[0];
                                if ((!firstBackend.apiKeys || firstBackend.apiKeys.length === 0) && loadedSettings.llmAggregatorApiKey) {
                                    firstBackend.apiKeys = [{
                                        id: `rescued-key-${Date.now()}`,
                                        label: 'キー 1',
                                        value: loadedSettings.llmAggregatorApiKey,
                                        isActive: true
                                    }];
                                    firstBackend.activeApiKeyIndex = 0;
                                }
                            }
                            state.settings.llmaggregatorBackends = backends;
                            state.settings.llmaggregatorActiveBackendIndex = (backends.length > 0) ? 0 : -1;

                            const openRouterBackend = backends.find(backend => /(^|\.)openrouter\.ai$/i.test((() => {
                                try { return new URL(backend.url).hostname; } catch { return ''; }
                            })()));
                            if (openRouterBackend) {
                                if (!loadedSettings.hasOwnProperty('openrouterApiKeys')) {
                                    loadedSettings.openrouterApiKeys = (openRouterBackend.apiKeys || []).map(key => ({ ...key }));
                                }
                                if (!loadedSettings.hasOwnProperty('openrouterActiveApiKeyIndex')) {
                                    loadedSettings.openrouterActiveApiKeyIndex = (openRouterBackend.apiKeys || []).findIndex(key => key.isActive);
                                }
                                if (!loadedSettings.hasOwnProperty('openrouterApiKey')) {
                                    loadedSettings.openrouterApiKey = (openRouterBackend.apiKeys || []).find(key => key.isActive)?.value
                                        || loadedSettings.llmAggregatorApiKey
                                        || '';
                                }
                                const migratedOpenRouterSettings = {
                                    openrouterModelName: 'llmAggregatorModelName',
                                    openrouterSystemPrompt: 'llmAggregatorSystemPrompt',
                                    openrouterEnableSystemPromptDefault: 'llmAggregatorEnableSystemPromptDefault',
                                    openrouterTemperature: 'llmAggregatorTemperature',
                                    openrouterMaxTokens: 'llmAggregatorMaxTokens',
                                    openrouterTopP: 'llmAggregatorTopP',
                                    openrouterPresencePenalty: 'llmAggregatorPresencePenalty',
                                    openrouterFrequencyPenalty: 'llmAggregatorFrequencyPenalty',
                                    openrouterStreamingOutput: 'llmAggregatorStreamingOutput',
                                    openrouterStreamingSpeed: 'llmAggregatorStreamingSpeed',
                                };
                                Object.entries(migratedOpenRouterSettings).forEach(([newKey, oldKey]) => {
                                    if (!loadedSettings.hasOwnProperty(newKey) && loadedSettings.hasOwnProperty(oldKey)) {
                                        loadedSettings[newKey] = loadedSettings[oldKey];
                                    }
                                });
                            }

                            for (const key in loadedSettings) {
                                if (key === 'darkMode' || key === 'memoWidth' || key === 'showCollapseButtons') continue;
                                if (key in defaultSettings) {
                                    const loadedValue = loadedSettings[key];
                                    const defaultValue = defaultSettings[key];

                                    if (typeof defaultValue === 'boolean') {


                                        state.settings[key] = loadedValue === true;
                                    } else if (typeof defaultValue === 'number' || defaultValue === null) {
                                        let num = parseFloat(loadedValue);
                                        if (isNaN(num)) {
                                            state.settings[key] = defaultValue;
                                        } else {
                                            state.settings[key] = num;
                                        }
                                    } else {
                                        state.settings[key] = loadedValue;
                                    }
                                }
                            }

                            if (!API_PROVIDERS.some((provider) => provider.value === state.settings.apiProvider)) {
                                state.settings.apiProvider = 'gemini';
                            }
                            if (!['light', 'dark'].includes(state.settings.theme)) {
                                state.settings.theme = 'light';
                            }
                            state.settings.autoScrollResponseCharacterLimit = normalizeAutoScrollResponseCharacterLimit(
                                state.settings.autoScrollResponseCharacterLimit
                            );
                            if (!Array.isArray(state.settings.openrouterSelectedModels)) {
                                state.settings.openrouterSelectedModels = [...DEFAULT_OPENROUTER_SELECTED_MODELS];
                            } else {
                                state.settings.openrouterSelectedModels = [...new Set(
                                    state.settings.openrouterSelectedModels
                                        .filter((modelId) => typeof modelId === 'string' && modelId.trim() && !/:batch$/i.test(modelId.trim()))
                                        .map((modelId) => modelId.trim())
                                )];
                            }
                            if (!Array.isArray(state.settings.openrouterModelCatalog)) {
                                state.settings.openrouterModelCatalog = [];
                            }
                            const openrouterCatalogFetchedAt = Number(state.settings.openrouterModelCatalogFetchedAt);
                            state.settings.openrouterModelCatalogFetchedAt = Number.isFinite(openrouterCatalogFetchedAt)
                                && openrouterCatalogFetchedAt > 0
                                ? openrouterCatalogFetchedAt
                                : null;
                            if (state.settings.openrouterModelName === 'openrouter/auto'
                                || /:batch$/i.test(String(state.settings.openrouterModelName || '').trim())) {
                                state.settings.openrouterModelName = DEFAULT_OPENROUTER_MODEL;
                            }
                            if (state.settings.apiProviderCycle && typeof state.settings.apiProviderCycle === 'object') {
                                state.settings.apiProviderCycle = {
                                    ...defaultSettings.apiProviderCycle,
                                    ...state.settings.apiProviderCycle,
                                };
                                delete state.settings.apiProviderCycle.dummy;
                            }

                            const removedSettingKeys = settingsArray
                                .map((item) => item.key)
                                .filter((key) => /^(?:twinEngine|showTwinEngine|showFooterTwinEngine|showFooterResummarize|dummyTwinEngine|enableSessionLinking|showSessionLinkingSettings|enableCryscroller|cryscroller|enableSettingsCryscroller|enableHistoryCryscroller|enableImmersiveScrolling|enableDynamicScrollMarkerColor|enableProofreading|showProofreadingSettings|proofreading|activeProofreadingConfigId|enableImageUrlReplacement|imageUrlReplacementBase|enableAutoBaseUrlDetection|enableFuzzySearchNormalization|fuzzySearchThreshold|characterNamesList|enableRomajiToKatakanaConversion|dummyErrorDebugMode|dummyDummyModel|dummyEnableDummyModel|showDiceButton|diceMinValue|diceMaxValue|backgroundImageBlob|historyBackgroundImageBlob|settingsBackgroundImageBlob|showUserIcon|userIconBlob|showUserName|userName|showAiIcon|aiIconBlob|showAiName|aiName|iconName|messageIcon|dummyUser|enableDummyUser|dummyModel|enableDummyModel|concatDummyModel|(?:gemini|deepSeek|claude|openai|xai|llmAggregator)(?:DummyUser|EnableDummyUser|DummyModel|EnableDummyModel|ConcatDummyModel)|webhookUrl|webhookFormat|enableWebhookNotification|webhooks|showNewChatButton|showDeleteSessionButton|showCopySessionButton|showHeaderMenuButton|showBulkHistoryActions|disableLoadChatConfirmationWhileSending|autoCloseOtherSettings|autoCloseDisplaySettings|showApiProviderToggleFooter|showFooterCycleApiKeyBtn|showPasteButtonInFooter|showSettingsScrollToTopButton|showSettingsScrollToBottomButton)/.test(key));
                            if (removedSettingKeys.length > 0) {
                                try {
                                    const cleanupStore = this._getStore(SETTINGS_STORE, 'readwrite');
                                    const cleanupRequests = removedSettingKeys.map((key) => new Promise((resolveCleanup, rejectCleanup) => {
                                        const deleteRequest = cleanupStore.delete(key);
                                        deleteRequest.onsuccess = () => resolveCleanup();
                                        deleteRequest.onerror = () => rejectCleanup(deleteRequest.error);
                                    }));
                                    await Promise.all(cleanupRequests);
                                } catch (error) {
                                    console.warn('設定の移行または廃止済み設定の削除に失敗しました:', error);
                                }
                            }

                            resolve(state.settings);
                        };
                        request.onerror = (event) => reject(`設定読み込みエラー: ${event.target.error}`);
                    } catch (error) {
                        reject(error);
                    }
                });
            },

            async saveChat(optionalTitle = null, allowEmptyChat = false) {
                await this.openDB();
                if (!state.currentMessages?.length && !state.currentComfyImages?.length && !allowEmptyChat) {
                    return Promise.resolve(state.currentChatId);
                }
                return new Promise((resolve, reject) => {
                    try {
                        const store = this._getStore(CHATS_STORE, 'readwrite');
                        const now = Date.now();

                        const messagesToSave = state.currentMessages.map(msg => ({
                            role: msg.role, content: msg.content, timestamp: msg.timestamp,
                            thoughtSummary: msg.thoughtSummary || null,
                            deepSeekThoughtSummary: msg.deepSeekThoughtSummary || null,
                            xaiThoughtSummary: msg.xaiThoughtSummary || null,
                            generatedByApiProvider: msg.generatedByApiProvider || null,
                            generatedByModel: msg.generatedByModel || null,
                            contextWindowTokens: Number(msg.contextWindowTokens) || null,
                            finishReason: msg.finishReason, finishMessage: msg.finishMessage,
                            safetyRatings: msg.safetyRatings, promptFeedback: msg.promptFeedback, error: msg.error,
                            isCascaded: msg.isCascaded, isSelected: msg.isSelected, siblingGroupId: msg.siblingGroupId,
                            groundingMetadata: msg.groundingMetadata, attachments: msg.attachments,
                            usageMetadata: msg.usageMetadata,
                            lorebookContext: msg.lorebookContext,
                            initialPrompt: msg.initialPrompt,
                            ...(msg.comfyImages?.length && { comfyImages: msg.comfyImages }),
                            thoughtSummaryOpen: msg.thoughtSummaryOpen
                        }));

                        const executeSave = (chatIdToUse, existingData) => {
                            let title = optionalTitle;
                            if (title === null) {
                                if (existingData && existingData.title) title = existingData.title;
                                else {
                                    const firstUserMessage = state.currentMessages.find(m => m.role === 'user');
                                    title = firstUserMessage?.content?.substring(0, 50) || "無題のチャット";
                                }
                            }

                            const chatData = {
                                messages: messagesToSave,
                                ...(state.currentComfyImages?.length && { comfyImages: state.currentComfyImages }),
                                updatedAt: now,
                                createdAt: existingData ? existingData.createdAt : now,
                                title: title,
                                lorebookId: lorebookUtils.normalizeStoredLorebookId(state.currentLorebookId),
                            };

                            if (state.settings.persistMessageCollapseState) {
                                chatData.collapsedStates = Object.fromEntries(state.messageCollapsedStates);
                            }

                            if (chatIdToUse) {
                                chatData.id = chatIdToUse;
                            }

                            const putRequest = store.put(chatData);
                            putRequest.onsuccess = (event) => {
                                const savedId = event.target.result;
                                if (!state.currentChatId && savedId) {
                                    state.currentChatId = savedId;
                                }
                                if ((state.currentChatId || savedId) === (chatIdToUse || savedId)) {
                                    uiUtils.updateChatTitle(chatData.title);
                                }
                                resolve(state.currentChatId || savedId);
                            };
                            putRequest.onerror = (e) => reject(`チャット保存putエラー: ${e.target.error}`);
                        };

                        if (state.currentChatId) {
                            const getRequest = store.get(state.currentChatId);
                            getRequest.onsuccess = (e) => {
                                const existing = e.target.result;
                                if (!existing) {
                                    state.currentChatId = null;
                                    executeSave(null, null);
                                } else {
                                    executeSave(state.currentChatId, existing);
                                }
                            };
                            getRequest.onerror = () => {
                                state.currentChatId = null;
                                executeSave(null, null);
                            };
                        } else {
                            executeSave(null, null);
                        }
                    } catch (error) {
                        reject(error);
                    }
                });
            },

            async updateChatTitleDb(id, newTitle) {
                await this.openDB();
                return new Promise((resolve, reject) => {
                    try {
                        const store = this._getStore(CHATS_STORE, 'readwrite');
                        const getRequest = store.get(id);
                        getRequest.onsuccess = (event) => {
                            const chatData = event.target.result;
                            if (chatData) {
                                chatData.title = newTitle;
                                chatData.updatedAt = Date.now();
                                const putRequest = store.put(chatData);
                                putRequest.onsuccess = () => resolve();
                                putRequest.onerror = (e) => reject(`タイトル更新putエラー: ${e.target.error}`);
                            } else {
                                reject(`チャットが見つかりません: ${id}`);
                            }
                        };
                        getRequest.onerror = (e) => reject(`タイトル更新取得エラー: ${e.target.error}`);
                    } catch (error) {
                        reject(error);
                    }
                });
            },

            async getChat(id) {
                await this.openDB();
                return new Promise((resolve, reject) => {
                    try {
                        const store = this._getStore(CHATS_STORE);
                        const request = store.get(id);
                        request.onsuccess = (event) => resolve(event.target.result);
                        request.onerror = (event) => reject(`チャット取得エラー: ${event.target.error}`);
                    } catch (error) {
                        reject(error);
                    }
                });
            },

            async getAllChats(sortBy = 'updatedAt') {
                await this.openDB();
                return new Promise((resolve, reject) => {
                    try {
                        const store = this._getStore(CHATS_STORE);
                        const indexName = sortBy === 'createdAt' ? CHAT_CREATEDAT_INDEX : CHAT_UPDATEDAT_INDEX;

                        if (!store.indexNames.contains(indexName)) {
                            const getAllRequest = store.getAll();
                            getAllRequest.onsuccess = (event) => resolve(event.target.result.reverse());
                            getAllRequest.onerror = (e) => reject(e.target.error);
                            return;
                        }

                        const index = store.index(indexName);
                        const request = index.openCursor(null, 'prev');
                        const chats = [];
                        request.onsuccess = (event) => {
                            const cursor = event.target.result;
                            if (cursor) {
                                chats.push(cursor.value);
                                cursor.continue();
                            } else {
                                resolve(chats);
                            }
                        };
                        request.onerror = (event) => reject(`一覧取得エラー: ${event.target.error}`);
                    } catch (error) {
                        reject(error);
                    }
                });
            },

            async deleteChat(id) {
                await this.openDB();
                return new Promise((resolve, reject) => {
                    try {
                        const store = this._getStore(CHATS_STORE, 'readwrite');
                        const request = store.delete(id);
                        request.onsuccess = () => resolve();
                        request.onerror = (event) => reject(`チャット削除エラー: ${event.target.error}`);
                    } catch (error) {
                        reject(error);
                    }
                });
            },

            async getAllLorebookRecords() {
                await this.openDB();
                return new Promise((resolve, reject) => {
                    try {
                        const store = this._getStore(LOREBOOKS_STORE);
                        const request = store.getAll();
                        request.onsuccess = (event) => resolve(event.target.result
                            .sort((left, right) => (Number(left.order) || 0) - (Number(right.order) || 0)));
                        request.onerror = (event) => reject(`Lorebook一覧取得エラー: ${event.target.error}`);
                    } catch (error) {
                        reject(error);
                    }
                });
            },

            async putLorebookRecord(record) {
                await this.openDB();
                return new Promise((resolve, reject) => {
                    try {
                        const store = this._getStore(LOREBOOKS_STORE, 'readwrite');
                        const request = store.put(record);
                        request.onsuccess = () => resolve(record);
                        request.onerror = (event) => reject(`Lorebook保存エラー: ${event.target.error}`);
                    } catch (error) {
                        reject(error);
                    }
                });
            },

            async putLorebookRecords(records) {
                await this.openDB();
                return new Promise((resolve, reject) => {
                    try {
                        const transaction = state.db.transaction([LOREBOOKS_STORE], 'readwrite');
                        const store = transaction.objectStore(LOREBOOKS_STORE);
                        transaction.oncomplete = () => resolve(records);
                        transaction.onerror = (event) => reject(`Lorebook一括保存エラー: ${event.target.error}`);
                        transaction.onabort = (event) => reject(`Lorebook一括保存が中断されました: ${event.target.error || ''}`);
                        records.forEach(record => store.put(record));
                    } catch (error) {
                        reject(error);
                    }
                });
            },

            async deleteLorebookRecord(id) {
                await this.openDB();
                return new Promise((resolve, reject) => {
                    try {
                        const store = this._getStore(LOREBOOKS_STORE, 'readwrite');
                        const request = store.delete(id);
                        request.onsuccess = () => resolve();
                        request.onerror = (event) => reject(`Lorebook削除エラー: ${event.target.error}`);
                    } catch (error) {
                        reject(error);
                    }
                });
            },

            async getAllInitialPrompts() {
                await this.openDB();
                return new Promise((resolve, reject) => {
                    const request = this._getStore(INITIAL_PROMPTS_STORE).getAll();
                    request.onsuccess = () => resolve(request.result || []);
                    request.onerror = () => reject(request.error);
                });
            },

            async putInitialPrompt(record) {
                await this.openDB();
                return new Promise((resolve, reject) => {
                    const request = this._getStore(INITIAL_PROMPTS_STORE, 'readwrite').put(record);
                    request.onsuccess = () => resolve();
                    request.onerror = () => reject(request.error);
                });
            },

            async putInitialPrompts(records) {
                await this.openDB();
                return new Promise((resolve, reject) => {
                    const transaction = state.db.transaction([INITIAL_PROMPTS_STORE], 'readwrite');
                    const store = transaction.objectStore(INITIAL_PROMPTS_STORE);
                    transaction.oncomplete = () => resolve();
                    transaction.onerror = () => reject(transaction.error);
                    transaction.onabort = () => reject(transaction.error);
                    records.forEach(record => store.put(record));
                });
            },

            async deleteInitialPrompt(id) {
                await this.openDB();
                return new Promise((resolve, reject) => {
                    const transaction = state.db.transaction([INITIAL_PROMPTS_STORE], 'readwrite');
                    transaction.oncomplete = () => resolve();
                    transaction.onerror = () => reject(transaction.error);
                    transaction.onabort = () => reject(transaction.error);
                    transaction.objectStore(INITIAL_PROMPTS_STORE).delete(id);
                });
            },

            async clearAllData() {
                await this.openDB();
                return new Promise((resolve, reject) => {
                    try {
                        const transaction = state.db.transaction([SETTINGS_STORE, CHATS_STORE, LOREBOOKS_STORE, INITIAL_PROMPTS_STORE], 'readwrite');
                        const settingsStore = transaction.objectStore(SETTINGS_STORE);
                        const chatsStore = transaction.objectStore(CHATS_STORE);
                        const lorebooksStore = transaction.objectStore(LOREBOOKS_STORE);

                        transaction.oncomplete = () => resolve();
                        transaction.onerror = (e) => reject(`データ全消去エラー: ${e.target.error}`);

                        settingsStore.clear();
                        chatsStore.clear();
                        lorebooksStore.clear();
                        transaction.objectStore(INITIAL_PROMPTS_STORE).clear();
                    } catch (error) {
                        reject(error);
                    }
                });
            },

            async clearAllChatsStore() {
                await this.openDB();
                return new Promise((resolve, reject) => {
                    try {
                        const store = this._getStore(CHATS_STORE, 'readwrite');
                        store.transaction.oncomplete = () => resolve();
                        store.transaction.onerror = (e) => reject(`履歴全消去エラー: ${e.target.error}`);
                        store.transaction.onabort = (e) => reject(`履歴全消去が中断されました: ${e.target.error || ''}`);
                        store.clear();
                    } catch (error) {
                        reject(error);
                    }
                });
            }
        };
