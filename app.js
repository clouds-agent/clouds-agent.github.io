// API 配置
const API_BASE = 'https://api.talesofai.cn';

// 状态
let isRunning = false; // 是否正在运行
let isPaused = false; // 是否暂停
let currentActivePage = 'like'; // 当前活动页面:'like' 或 'tools'
let likeStats = { total: 0, byTag: {}, startTime: null, lastIncrease: null };
let chartData = { labels: [], total: [], byTag: {} };
let userProfile = null;
let tagPageMap = {}; // 每个标签的当前页码
let tagFinished = {}; // 每个标签是否已完成

// 用户点赞相关状态
let selectedUsers = []; // 已选中的用户列表 [{uuid, name, avatar, followers, storyCount}]
let userPageMap = {}; // 每个用户的当前页码
let userFinished = {}; // 每个用户是否已完成
let userSearchDebounce = null; // 搜索防抖定时器
let currentUserConfirm = null; // 当前待确认的用户信息
let previousProfileData = null; // 上次用户数据(用于对比变化)

// 超时设置
let timeoutDuration = 1; // 无增长停止时间(分钟),0 表示无截止
let timeoutScope = 'all'; // 应用范围:'all', 'except-users', 'except-tags'

// 点赞速度
let likeSpeed = 200; // 默认 200ms

// 日志标志
let tagsFinishedLogged = false; // 标签完成日志是否已打印
let usersFinishedLogged = false; // 用户完成日志是否已打印

// 导航栏运行指示：离开页面后，该页按钮上出现细线动效
let statsBusy = false; // 工具页统计是否正在加载

function setNavBusy(page, busy) {
    const navLink = document.querySelector(`.nav-link[data-page="${page}"]`);
    if (!navLink) return;
    navLink.classList.toggle('loading', !!busy);
}

function syncNavBusy() {
    setNavBusy('like', isRunning && !isPaused && currentActivePage !== 'like');
    setNavBusy('tools', statsBusy && currentActivePage !== 'tools');
}

// 页面切换
function switchPage(pageName) {
    // 移除所有 active 类
    document.querySelectorAll('.nav-link').forEach(link => link.classList.remove('active'));
    document.querySelectorAll('.section').forEach(section => section.classList.remove('active'));

    // 添加 active 到当前页面
    const activeLink = document.querySelector(`.nav-link[data-page="${pageName}"]`);
    const activeSection = document.getElementById(pageName);

    if (activeLink) activeLink.classList.add('active');
    if (activeSection) activeSection.classList.add('active');

    currentActivePage = pageName;

    // 切换到非点赞页时,隐藏点赞记录
    if (pageName !== 'like') {
        hideLikeRecords();
    }

    // 刷新页按钮上的运行动效（只在离开该页时显示）
    syncNavBusy();
}

// 初始化导航点击事件
function setupNavigation() {
    document.querySelectorAll('.nav-link').forEach(link => {
        link.addEventListener('click', function(e) {
            e.preventDefault();
            const pageName = this.getAttribute('data-page');
            if (pageName) {
                switchPage(pageName);
            }
        });
    });
}

// 图库相关状态
let galleryPageIndex = 0;
let galleryTotal = 0;
let galleryLoading = false;
let galleryModality = 'PICTURE';
let galleryKeyword = '';
let galleryHasMore = false;
// 图库卡片对应的接口原始对象，导出时要用 uuid / url / status / modality
const galleryItemData = new Map();

// ============ 工具函数 ============

function getToken() {
    const token = localStorage.getItem('neta_token');
    console.log('getToken:', token ? '有 Token,长度' + token.length : '无 Token');
    return token;
}

function saveToken(token) {
    console.log('saveToken:', '保存 Token,长度', token.length);
    localStorage.setItem('neta_token', token);

    // 保存到账号列表
    saveAccountToHistory(token);

    console.log('验证读取:', localStorage.getItem('neta_token') ? '成功' : '失败');
}

function saveAccountToHistory(token) {
    try {
        // 从 token 中提取用户信息(这里简化处理,实际应该调用 API 获取)
        const accounts = JSON.parse(localStorage.getItem('neta_accounts') || '[]');

        // 检查是否已存在
        const exists = accounts.some(acc => acc.token === token);
        if (!exists) {
            // 新账号,添加到列表
            accounts.push({
                token: token,
                userId: token.substring(0, 8) + '...', // 临时显示,登录后再更新
                avatar: '',
                addedAt: Date.now()
            });
            localStorage.setItem('neta_accounts', JSON.stringify(accounts));
        }
    } catch (e) {
        console.error('保存账号历史失败:', e);
    }
}

function getAccountHistory() {
    try {
        return JSON.parse(localStorage.getItem('neta_accounts') || '[]');
    } catch (e) {
        console.error('读取账号历史失败:', e);
        return [];
    }
}

function removeAccountFromHistory(token) {
    try {
        const accounts = JSON.parse(localStorage.getItem('neta_accounts') || '[]');
        const filtered = accounts.filter(acc => acc.token !== token);
        localStorage.setItem('neta_accounts', JSON.stringify(filtered));
    } catch (e) {
        console.error('删除账号历史失败:', e);
    }
}

function clearToken() {
    localStorage.removeItem('neta_token');
    userProfile = null;

    // 清空点赞状态
    isRunning = false;
    syncNavBusy();
    isPaused = false;
    syncNavBusy();
    likeStats = { total: 0, byTag: {}, startTime: null, lastIncrease: null };
    chartData = { labels: [], total: [], byTag: {} };
    tagPageMap = {};
    tagFinished = {};

    // 清空日志和图表
    const logEl = document.getElementById('like-log');
    const chartEl = document.getElementById('like-chart');
    const progressEl = document.getElementById('like-progress');
    if (logEl) logEl.innerHTML = '';
    if (chartEl) chartEl.innerHTML = '';
    if (progressEl) progressEl.innerHTML = '';

    // 停止 Worker
    if (likeWorker) {
        likeWorker.postMessage({ action: 'stop' });
    }

    console.log('已清空点赞状态');
}

function getSavedTags() {
    const tags = localStorage.getItem('saved_tags');
    return tags ? JSON.parse(tags) : [];
}

function saveTags(tags) {
    localStorage.setItem('saved_tags', JSON.stringify(tags));
}

function showStatus(elementId, message, type) {
    const el = document.getElementById(elementId);
    if (el) {
        el.textContent = message;
        el.className = `status ${type}`;
    }
}

// ============ 用户搜索 ============

async function searchUsers(keyword) {
    if (!keyword || keyword.trim().length === 0) {
        return [];
    }

    const token = getToken();
    if (!token) {
        return [];
    }

    try {
        const res = await fetch(`${API_BASE}/v1/user/search?keywords=${encodeURIComponent(keyword.trim())}&page_index=0&page_size=50`, {
            headers: {
                'x-token': token,
                'x-platform': 'nieta-app/web'
            }
        });

        if (!res.ok) {
            console.error('搜索用户失败:', res.status);
            return [];
        }

        const data = await res.json();
        return data.list || [];
    } catch (error) {
        console.error('搜索用户异常:', error);
        return [];
    }
}

// 获取用户详细信息(准确的粉丝数)
async function getUserDetail(uuid) {
    const token = getToken();
    if (!token) {
        return null;
    }

    try {
        const res = await fetch(`${API_BASE}/v1/user/?uuid=${encodeURIComponent(uuid)}`, {
            headers: {
                'x-token': token,
                'x-platform': 'nieta-app/web'
            }
        });

        if (!res.ok) {
            console.error('获取用户详情失败:', res.status);
            return null;
        }

        const data = await res.json();
        return data;
    } catch (error) {
        console.error('获取用户详情异常:', error);
        return null;
    }
}

function showUserSuggestions(users) {
    const container = document.getElementById('user-suggestions');
    if (!container) return;

    if (users.length === 0) {
        container.innerHTML = '';
        container.style.display = 'none';
        return;
    }

    // 只显示头像和昵称,不显示粉丝数(搜索 API 的数据不准确)
    container.innerHTML = users.map(user => `
        <div class="suggestion-item" data-uuid="${user.uuid}">
            <img src="${user.avatar_url || ''}" alt="${user.nick_name}" class="suggestion-avatar" />
            <div class="suggestion-info">
                <div class="suggestion-name">${user.nick_name || '未知'}</div>
            </div>
        </div>
    `).join('');

    container.style.display = 'block';

    // 绑定点击事件,弹窗确认
    container.querySelectorAll('.suggestion-item').forEach(item => {
        item.addEventListener('click', () => {
            const uuid = item.dataset.uuid;
            const user = users.find(u => u.uuid === uuid);
            if (user) {
                showUserConfirmModal(user);
                container.style.display = 'none';
                document.getElementById('user-search').value = '';
            }
        });
    });
}

function initUserSearch() {
    const input = document.getElementById('user-search');
    if (!input) return;

    input.addEventListener('input', () => {
        const keyword = input.value.trim();

        // 清除之前的定时器
        if (userSearchDebounce) {
            clearTimeout(userSearchDebounce);
        }

        // 防抖 300ms
        userSearchDebounce = setTimeout(async () => {
            const users = await searchUsers(keyword);
            showUserSuggestions(users);
        }, 300);
    });

    // 点击外部关闭建议框
    document.addEventListener('click', (e) => {
        if (!e.target.closest('#user-suggestions') && !e.target.closest('#user-search')) {
            const container = document.getElementById('user-suggestions');
            if (container) container.style.display = 'none';
        }
    });
}

// ============ 用户确认模态框 ============

async function showUserConfirmModal(user) {
    currentUserConfirm = user;

    // 获取详细用户信息(准确的粉丝数)
    const detail = await getUserDetail(user.uuid);
    const followers = detail ? (detail.total_fans || 0) : 0;
    // story_count 是 null,要用 total_collections
    const stories = detail ? (detail.total_collections || 0) : 0;

    const modal = document.getElementById('user-confirm-modal');
    const avatar = document.getElementById('confirm-avatar');
    const name = document.getElementById('confirm-name');
    const followersEl = document.getElementById('confirm-followers');
    const storiesEl = document.getElementById('confirm-stories');

    if (avatar) avatar.src = user.avatar_url || '';
    if (name) name.textContent = user.nick_name || '未知';
    if (followersEl) followersEl.textContent = followers;
    if (storiesEl) storiesEl.textContent = stories;

    if (modal) modal.classList.add('show');
}

function closeUserConfirmModal() {
    const modal = document.getElementById('user-confirm-modal');
    if (modal) modal.classList.remove('show');
    currentUserConfirm = null;
}

function initUserConfirm() {
    const addBtn = document.getElementById('confirm-add-user');
    if (addBtn) {
        addBtn.addEventListener('click', async () => {
            if (currentUserConfirm) {
                await addUserToQueue(currentUserConfirm);
                closeUserConfirmModal();
            }
        });
    }
}

// ============ 用户任务队列 ============

async function addUserToQueue(user, exact) {
    if (selectedUsers.some(u => u.uuid === user.uuid)) {
        log(`用户 ${user.nick_name} 已在队列中`, 'error');
        return false;
    }

    let followers = 0;
    let storyCount = 0;

    if (exact) {
        followers = exact.followers || 0;
        storyCount = exact.storyCount || 0;
    } else {
        const detail = await getUserDetail(user.uuid);
        followers = detail ? (detail.total_fans || 0) : (user.subscriber_count || 0);
        storyCount = detail ? (detail.total_collections || 0) : (user.story_count || 0);
    }

    selectedUsers.push({
        uuid: user.uuid,
        name: user.nick_name,
        avatar: user.avatar_url,
        followers: followers,
        storyCount: storyCount
    });

    userPageMap[user.uuid] = 0;
    userFinished[user.uuid] = false;

    renderUserQueue();
    log(`已添加用户:${user.nick_name}(${storyCount} 作品,${followers} 粉丝)`, 'success');
    return true;
}

function removeUserFromQueue(uuid) {
    selectedUsers = selectedUsers.filter(u => u.uuid !== uuid);
    delete userPageMap[uuid];
    delete userFinished[uuid];
    renderUserQueue();
    log(`已移除用户`, 'info');
}

function renderUserQueue() {
    const container = document.getElementById('selected-users');
    if (!container) return;

    if (selectedUsers.length === 0) {
        container.innerHTML = '<div class="empty-tip">暂无用户,搜索后点击添加</div>';
        syncFollowRows();
        return;
    }

    container.innerHTML = selectedUsers.map(user => `
        <div class="user-queue-item">
            <img src="${user.avatar || ''}" alt="${user.name}" class="user-queue-avatar" />
            <div class="user-queue-info">
                <div class="user-queue-name">${user.name}</div>
                <div class="user-queue-meta">${user.followers || 0} 粉丝 · ${user.storyCount || 0} 作品</div>
            </div>
            <button class="user-queue-remove" data-uuid="${user.uuid}">×</button>
        </div>
    `).join('');

    // 绑定移除事件
    container.querySelectorAll('.user-queue-remove').forEach(btn => {
        btn.addEventListener('click', () => {
            const uuid = btn.dataset.uuid;
            removeUserFromQueue(uuid);
        });
    });

    syncFollowRows();
}

// ============ 关注用户快捷添加 ============

const FOLLOW_PAGE_SIZE = 50;

let followUsers = [];
let followPage = 0;
let followTotal = 0;
let followLoaded = false;
let followLoading = false;

function followEscape(text) {
    return String(text == null ? '' : text)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');
}

async function fetchFollowList(page) {
    const token = getToken();
    if (!token) return null;

    try {
        const res = await fetch(`${API_BASE}/v1/user/subscribe-list?page_index=${page}&page_size=${FOLLOW_PAGE_SIZE}`, {
            headers: {
                'x-token': token,
                'x-platform': 'nieta-app/web'
            }
        });

        if (!res.ok) {
            console.error('获取关注列表失败:', res.status);
            return null;
        }

        return await res.json();
    } catch (error) {
        console.error('获取关注列表异常:', error);
        return null;
    }
}

function renderFollowList() {
    const list = document.getElementById('follow-list');
    const status = document.getElementById('follow-status');
    const moreBtn = document.getElementById('follow-more');
    if (!list) return;

    if (followUsers.length === 0) {
        list.innerHTML = '<div class="follow-empty">还没有关注任何用户</div>';
    } else {
        list.innerHTML = followUsers.map(user => {
            const name = user.name || '未知';
            const fans = user.total_fans == null ? 0 : user.total_fans;
            const works = user.total_collections == null ? 0 : user.total_collections;
            return `
                <button type="button" class="follow-item" data-uuid="${followEscape(user.uuid)}" data-name="${followEscape(name)}">
                    <img class="follow-avatar" src="${followEscape(user.avatar_url || '')}" alt="" loading="lazy" />
                    <span class="follow-info">
                        <span class="follow-name">${followEscape(name)}</span>
                        <span class="follow-meta">${fans} 粉丝 · ${works} 作品</span>
                    </span>
                    <span class="follow-add">
                        <svg class="follow-add__plus" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 5.8v12.4" /><path d="M5.8 12h12.4" /></svg>
                        <svg class="follow-add__check" viewBox="0 0 24 24" aria-hidden="true"><path d="M5.6 12.6 9.9 17 18.4 7.4" /></svg>
                        <span class="follow-add__text">添加</span>
                    </span>
                </button>
            `;
        }).join('');
    }

    if (status) {
        status.textContent = followTotal > 0
            ? (followUsers.length >= followTotal ? `共 ${followTotal} 人` : `已显示 ${followUsers.length} / ${followTotal}`)
            : '';
    }

    if (moreBtn) {
        moreBtn.hidden = !(followLoaded && followUsers.length < followTotal && !followLoading);
    }

    syncFollowRows();
}

function syncFollowRows() {
    const list = document.getElementById('follow-list');
    if (!list) return;

    list.querySelectorAll('.follow-item').forEach(item => {
        const uuid = item.dataset.uuid;
        const added = selectedUsers.some(u => u.uuid === uuid);
        item.classList.toggle('is-added', added);
        const text = item.querySelector('.follow-add__text');
        if (text) text.textContent = added ? '已添加' : '添加';
    });
}

async function loadFollowUsers(reset) {
    if (followLoading) return;
    const status = document.getElementById('follow-status');
    const list = document.getElementById('follow-list');

    if (reset) {
        followUsers = [];
        followPage = 0;
        followTotal = 0;
        followLoaded = false;
        if (list) list.innerHTML = '<div class="follow-empty">加载中…</div>';
    }

    followLoading = true;
    if (status) status.textContent = '加载中…';

    const data = await fetchFollowList(followPage);

    followLoading = false;

    if (!data) {
        if (status) status.textContent = '获取失败，请检查登录状态';
        if (list && followUsers.length === 0) list.innerHTML = '';
        renderFollowList();
        return;
    }

    const pageList = data.list || [];
    followTotal = data.total || pageList.length;
    followUsers = followUsers.concat(pageList);
    followPage += 1;
    followLoaded = true;

    renderFollowList();
}

async function toggleFollowPanel() {
    const panel = document.getElementById('follow-panel');
    const toggle = document.getElementById('follow-toggle');
    const count = document.getElementById('follow-count');
    if (!panel || !toggle) return;

    const willOpen = panel.hidden;
    panel.hidden = !willOpen;
    toggle.setAttribute('aria-expanded', willOpen ? 'true' : 'false');
    toggle.classList.toggle('is-open', willOpen);

    if (count) count.hidden = !(followTotal > 0);
    if (willOpen && !followLoaded && !followLoading) {
        await loadFollowUsers(true);
        if (count) {
            count.textContent = followTotal;
            count.hidden = false;
        }
    }
}

function setupFollowPanel() {
    const toggle = document.getElementById('follow-toggle');
    const list = document.getElementById('follow-list');
    const moreBtn = document.getElementById('follow-more');
    if (!toggle) return;

    toggle.addEventListener('click', () => {
        toggleFollowPanel();
    });

    if (moreBtn) {
        moreBtn.addEventListener('click', () => {
            loadFollowUsers(false);
        });
    }

    if (list) {
        list.addEventListener('click', async (event) => {
            const item = event.target.closest('.follow-item');
            if (!item || item.classList.contains('is-added')) return;

            const uuid = item.dataset.uuid;
            const user = followUsers.find(u => u.uuid === uuid);
            if (!user) return;

            const ok = await addUserToQueue({
                uuid: user.uuid,
                nick_name: user.name,
                avatar_url: user.avatar_url
            }, {
                followers: user.total_fans || 0,
                storyCount: user.total_collections || 0
            });

            if (ok) syncFollowRows();
        });
    }
}

// ============ 获取用户作品 ============

async function getUserStories(uuid, page = 0, size = 20) {
    const token = getToken();
    if (!token) {
        return [];
    }

    try {
        const res = await fetch(`${API_BASE}/v2/story/user-stories?uuid=${encodeURIComponent(uuid)}&page_index=${page}&page_size=${size}`, {
            headers: {
                'x-token': token,
                'x-platform': 'nieta-app/web'
            }
        });

        if (!res.ok) {
            console.error('获取用户作品失败:', res.status);
            return [];
        }

        const data = await res.json();
        const list = data.list || [];
        console.log('获取用户作品:', uuid, '页码', page, '返回', list.length, '个');
        // 返回 storyId 和 title 字段
        return list.map(item => ({
            storyId: item.storyId,
            title: item.name,
            likeCount: item.likeCount,
            sameStyleCount: item.sameStyleCount
        }));
    } catch (error) {
        console.error('获取用户作品异常:', error);
        return [];
    }
}

// ============ 个人主页 ============

function openProfile() {
    const modal = document.getElementById('profile-modal');
    if (modal) {
        modal.classList.add('show');
    }
}

function closeProfile() {
    const modal = document.getElementById('profile-modal');
    if (modal) {
        modal.classList.remove('show');
    }
}

// 从 token 的 JWT 载荷里读过期时间(expires_at 为秒级时间戳)
function getTokenExpiryDate() {
    try {
        const token = getToken();
        if (!token) return null;
        const parts = token.split('.');
        if (parts.length < 2) return null;
        let b64 = parts[1].replace(/-/g, '+').replace(/_/g, '/');
        while (b64.length % 4 !== 0) b64 += '=';
        const payload = JSON.parse(decodeURIComponent(escape(atob(b64))));
        const exp = payload.expires_at || payload.exp;
        if (!exp) return null;
        const date = new Date(exp * 1000);
        return isNaN(date.getTime()) ? null : date;
    } catch (e) {
        return null;
    }
}

// 在个人主页 ID 右侧显示「当前 token 将在 yyyy.mm.dd 过期」
function updateTokenExpiryUI() {
    const el = document.getElementById('profile-token-expire');
    if (!el) return;
    const date = getTokenExpiryDate();
    if (!date) {
        el.hidden = true;
        el.textContent = '';
        el.classList.remove('is-expiring');
        return;
    }
    const ymd = date.getFullYear() + '.' +
        String(date.getMonth() + 1).padStart(2, '0') + '.' +
        String(date.getDate()).padStart(2, '0');
    el.textContent = '当前 token 将在 ' + ymd + ' 过期';
    el.hidden = false;
    el.classList.toggle('is-expiring', (date.getTime() - Date.now()) < 30 * 24 * 3600 * 1000);
}

function updateProfileUI() {
    if (!userProfile) {
        console.log('没有用户信息,不更新 UI');
        return;
    }

    updateTokenExpiryUI();

    console.log('更新用户界面:', userProfile);

    // 更新右上角头像和用户名
    const headerAvatar = document.getElementById('header-avatar');
    const headerName = document.getElementById('header-name');
    const userProfileBtn = document.getElementById('user-profile');

    if (userProfileBtn) {
        userProfileBtn.style.display = 'flex';
    }

    if (headerAvatar && userProfile.avatar) {
        headerAvatar.src = userProfile.avatar;
        headerAvatar.style.display = 'block';
    }

    if (headerName) {
        headerName.textContent = userProfile.name || '-';
    }

    // 更新个人主页悬浮窗
    const avatarImg = document.getElementById('profile-avatar-img');
    if (avatarImg && userProfile.avatar) {
        avatarImg.src = userProfile.avatar;
        avatarImg.style.display = 'block';
    }

    const nameEl = document.getElementById('profile-name');
    if (nameEl) nameEl.textContent = userProfile.name || '-';

    const followingEl = document.getElementById('profile-following');
    if (followingEl) followingEl.textContent = userProfile.following || 0;

    const followersEl = document.getElementById('profile-followers');
    if (followersEl) followersEl.textContent = userProfile.followers || 0;

    const energyEl = document.getElementById('profile-energy');
    if (energyEl) energyEl.textContent = (userProfile.energy !== undefined ? userProfile.energy : '-');

    const likesEl = document.getElementById('profile-likes');
    if (likesEl) likesEl.textContent = userProfile.likes || 0;

    const sameStyleEl = document.getElementById('profile-same-style');
    if (sameStyleEl) sameStyleEl.textContent = userProfile.sameStyle || 0;

    // 显示数据变化提示
    if (previousProfileData) {
        showStatDelta('profile-following', userProfile.following, previousProfileData.following);
        showStatDelta('profile-followers', userProfile.followers, previousProfileData.followers);
        showStatDelta('profile-energy', userProfile.energy, previousProfileData.energy);
        showStatDelta('profile-likes', userProfile.likes, previousProfileData.likes);
        showStatDelta('profile-same-style', userProfile.sameStyle, previousProfileData.sameStyle);
    }

    // 保存当前数据用于下次对比
    previousProfileData = { ...userProfile };
}

function showStatDelta(elementId, newValue, oldValue) {
    const el = document.getElementById(elementId);
    if (!el) return;

    // 移除旧的 delta
    const oldDelta = el.querySelector('.stat-delta');
    if (oldDelta) oldDelta.remove();

    // 计算变化
    const newNum = Number(newValue) || 0;
    const oldNum = Number(oldValue) || 0;
    const delta = newNum - oldNum;

    if (delta === 0) return;

    // 创建 delta 元素
    const deltaEl = document.createElement('div');
    deltaEl.className = `stat-delta ${delta > 0 ? 'positive' : 'negative'} show`;
    deltaEl.textContent = delta > 0 ? `+${delta}` : delta;

    // 插入到数值前面
    el.insertBefore(deltaEl, el.firstChild);

    // 5 秒后移除
    setTimeout(() => {
        if (deltaEl.parentNode) {
            deltaEl.remove();
        }
    }, 5000);
}

async function loadUserProfile() {
    const token = getToken();
    if (!token) {
        console.log('没有 Token,无法加载用户信息');
        return null;
    }

    try {
        const res = await fetch(`${API_BASE}/v1/user/`, {
            headers: { 'x-token': token, 'x-platform': 'nieta-app/web' }
        });

        if (!res.ok) {
            console.error('获取用户信息失败:', res.status);
            // 401/403 表示 token 无效或过期，自动清除
            if (res.status === 401 || res.status === 403) {
                console.log('Token 无效或已过期，自动清除');
                clearToken();
            }
            return null;
        }

        const data = await res.json();
        console.log('用户信息:', data);

        // 保存旧数据用于对比
        const oldProfile = userProfile ? { ...userProfile } : null;

        userProfile = {
            uuid: data.uuid || '',
            name: data.nick_name || data.name || '用户',
            avatar: data.avatar_url || '',
            following: data.total_subscribes || 0,
            followers: data.total_fans || 0,
            energy: data.ap_info?.ap || 0,
            likes: data.total_likes || 0,
            sameStyle: data.total_same_style || 0
        };

        updateProfileUI();
        return userProfile;
    } catch (error) {
        console.error('加载用户信息失败:', error);
        return null;
    }
}

// ============ 导航 ============

function setupNavigation() {
    document.querySelectorAll('.nav-link').forEach(link => {
        link.addEventListener('click', (e) => {
            e.preventDefault();
            const pageName = link.getAttribute('data-page');
            if (pageName) {
                switchPage(pageName);

                // 点赞按钮连续点击 5 次显示点赞记录
                if (pageName === 'like') {
                    likeNavClickCount++;
                    clearTimeout(likeNavClickTimeout);

                    if (likeNavClickCount >= 5) {
                        showLikeRecords();
                        likeNavClickCount = 0;
                    } else {
                        likeNavClickTimeout = setTimeout(() => {
                            likeNavClickCount = 0;
                        }, 1000); // 1 秒内连续点击才算
                    }
                }
            }
        });
    });

    // Kards 按钮双击
    const kardsBtn = document.getElementById('rightmost');
    if (kardsBtn) {
        let kardsClickTimeout = null;
        let kardsLastClickTime = 0;

        // 加载图标
        const iconImg = new Image();
        iconImg.src = 'images/kards-icon.png';
        iconImg.onload = function() {
            kardsBtn.classList.add('loaded');
        };
        iconImg.onerror = function() {
            kardsBtn.style.display = 'none';
        };

        kardsBtn.addEventListener('click', function(e) {
            e.preventDefault();
            const now = Date.now();

            if (now - kardsLastClickTime < 300) {
                if (kardsClickTimeout) {
                    clearTimeout(kardsClickTimeout);
                    kardsClickTimeout = null;
                }
                // 双击,切换到 Kards 页面
                switchPage('kards');
            } else {
                kardsClickTimeout = setTimeout(() => {
                    kardsClickTimeout = null;
                }, 300);
            }

            kardsLastClickTime = now;
        });
    }
}

// ============ 登录/登出 ============

function setupLogin() {
    const loginBtn = document.getElementById('login-btn');
    const logoutBtn = document.getElementById('logout-btn');
    const userProfileBtn = document.getElementById('user-profile');

    console.log('setupLogin 执行,getToken:', getToken());

    // 检查是否已登录,已登录则关闭登录窗口
    if (getToken()) {
        console.log('已登录,关闭登录窗口');
        const loginModal = document.getElementById('login-modal');
        if (loginModal) {
            loginModal.classList.remove('show');
            console.log('登录窗口已关闭');
        }
        // 注意: 不在这里调用 updateProfileUI(), 因为 userProfile 还没加载
        // loadUserProfile() 成功后会自动调用 updateProfileUI()
    } else {
        console.log('未登录,保持登录窗口显示');
    }

    // 绑定登录按钮事件(最重要,放在最前面)
    if (loginBtn) {
        console.log('找到登录按钮,绑定事件');
        loginBtn.addEventListener('click', handleLogin);
        console.log('登录按钮事件已绑定');
    } else {
        console.error('找不到登录按钮!');
    }

    // 延迟加载快捷登录列表
    setTimeout(() => {
        loadQuickLoginList();
    }, 100);

    if (logoutBtn) {
        logoutBtn.addEventListener('click', () => {
            clearToken();
            closeProfile();
            const loginModal = document.getElementById('login-modal');
            if (loginModal) {
                loginModal.classList.add('show');
            }
            document.getElementById('token-input').value = '';
            showStatus('login-status', '', '');
            // 隐藏右上角用户信息
            const userProfileBtn = document.getElementById('user-profile');
            if (userProfileBtn) {
                userProfileBtn.style.display = 'none';
            }
        });
    }

    if (userProfileBtn) {
        userProfileBtn.addEventListener('click', () => {
            if (!getToken()) {
                const loginModal = document.getElementById('login-modal');
                if (loginModal) {
                    loginModal.classList.add('show');
                }
                return;
            }
            openProfile();
        });
    }

    // 拦截需要登录的功能
    setupLoginInterceptor();
}

function setupLoginInterceptor() {
    // 拦截点赞按钮
    const startBtn = document.getElementById('start-like');
    if (startBtn) {
        startBtn.addEventListener('click', (e) => {
            if (!getToken()) {
                e.preventDefault();
                const loginModal = document.getElementById('login-modal');
                if (loginModal) {
                    loginModal.classList.add('show');
                }
                alert('请先登录');
            }
        }, true);
    }
}

function closeLoginModal() {
    console.log('closeLoginModal 被调用');
    const loginModal = document.getElementById('login-modal');
    if (loginModal) {
        loginModal.classList.remove('show');
        console.log('登录窗口已关闭');
    }
}

// 记录登录到 Cloudflare Workers
async function updateAccountInHistory(token, profile) {
    try {
        const accounts = JSON.parse(localStorage.getItem('neta_accounts') || '[]');
        const index = accounts.findIndex(acc => acc.token === token);
        if (index !== -1) {
            accounts[index].userId = profile.name;
            accounts[index].avatar = profile.avatar;
            accounts[index].lastLogin = Date.now();
            localStorage.setItem('neta_accounts', JSON.stringify(accounts));
        }
    } catch (e) {
        console.error('更新账号历史失败:', e);
    }
}

// 日志功能已移除(Cloudflare Workers 需要 VPN,用不了)

// 显示快捷登录列表
function showQuickLogin() {
    const listEl = document.getElementById('quick-login-list');
    const dividerEl = document.getElementById('quick-login-divider');
    const quickBtn = document.getElementById('quick-login-btn');

    if (listEl.style.display === 'block') {
        // 已展开,收起
        listEl.style.display = 'none';
        dividerEl.style.display = 'none';
        quickBtn.textContent = '👤 快捷登录';
    } else {
        // 未展开,加载并显示
        loadQuickLoginList();
        listEl.style.display = 'block';
        dividerEl.style.display = 'block';
        quickBtn.textContent = '收起';
    }
}

// 加载快捷登录列表
function loadQuickLoginList() {
    const listEl = document.getElementById('quick-login-list');
    if (!listEl) return;

    const accounts = getAccountHistory();

    if (accounts.length === 0) {
        const quickBtn = document.getElementById('quick-login-btn');
        if (quickBtn) quickBtn.style.display = 'none';
        return;
    }

    listEl.innerHTML = '';

    accounts.forEach((acc, index) => {
        const item = document.createElement('div');
        item.className = 'quick-login-item';

        const avatarUrl = acc.avatar || 'data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHdpZHRoPSIzNiIgaGVpZ2h0PSIzNiI+PGNpcmNsZSBjeD0iMTgiIGN5PSIxOCIgcj0iMTgiIGZpbGw9IiNkMmQyZDciLz48dGV4dCB4PSIxOCIgeT0iMjIiIGZpbGw9IiM4Njg2OGIiIGZvbnQtc2l6ZT0iMTQiIHRleHQtYW5jaG9yPSJtaWRkbGUiPj88L3RleHQ+PC9zdmc+';
        const userId = acc.userId || acc.token.substring(0, 8) + '...';

        item.innerHTML = `
            <img src="${avatarUrl}" alt="avatar" class="quick-login-avatar" onerror="this.src='data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHdpZHRoPSIzNiIgaGVpZ2h0PSIzNiI+PGNpcmNsZSBjeD0iMTgiIGN5PSIxOCIgcj0iMTgiIGZpbGw9IiNkMmQyZDciLz48dGV4dCB4PSIxOCIgeT0iMjIiIGZpbGw9IiM4Njg2OGIiIGZvbnQtc2l6ZT0iMTQiIHRleHQtYW5jaG9yPSJtaWRkbGUiPj88L3RleHQ+PC9zdmc+'">
            <div class="quick-login-info">
                <div class="quick-login-name">${userId}</div>
            </div>
            <button class="quick-login-delete" onclick="deleteQuickLogin(${index})">删除</button>
        `;

        // 点击账号快速登录
        item.addEventListener('click', (e) => {
            if (!e.target.classList.contains('quick-login-delete')) {
                selectQuickLogin(acc.token);
            }
        });

        listEl.appendChild(item);
    });
}

// 选择快捷登录
function selectQuickLogin(token) {
    localStorage.setItem('neta_token', token);
    location.reload();
}

// 删除快捷登录
function deleteQuickLogin(index) {
    if (!confirm('确定要删除这个账号吗?')) return;

    const accounts = getAccountHistory();
    if (index >= 0 && index < accounts.length) {
        accounts.splice(index, 1);
        localStorage.setItem('neta_accounts', JSON.stringify(accounts));
        loadQuickLoginList();

        // 如果列表为空,隐藏按钮
        if (accounts.length === 0) {
            const quickBtn = document.getElementById('quick-login-btn');
            if (quickBtn) quickBtn.style.display = 'none';
        }
    }
}

// 复制 Token
function copyToken() {
    const token = getToken();
    if (!token) {
        showToast('未登录');
        return;
    }
    navigator.clipboard.writeText(token).then(() => {
        showToast('✅ Token 已复制');
    }).catch(() => {
        showToast('❌ 复制失败');
    });
}

// 显示提示
let toastContainer = null;
function showToast(message, url = null) {
    // 创建或复用容器
    if (!toastContainer) {
        toastContainer = document.createElement('div');
        toastContainer.className = 'toast-stack';
        document.body.appendChild(toastContainer);
    }

    const toast = document.createElement('div');
    toast.className = 'toast';
    toast.style.cursor = url ? 'pointer' : 'default';

    toast.textContent = message;

    if (url) {
        toast.addEventListener('click', () => {
            window.open(url, '_blank');
        });
    }

    toastContainer.appendChild(toast);
    setTimeout(() => {
        toast.style.opacity = '0';
        toast.style.transition = 'opacity 0.3s';
        setTimeout(() => toast.remove(), 300);
    }, 2000);
}

// 全局函数,供 HTML onclick 调用
function handleLoginClick() {
    console.log('handleLoginClick 被调用');
    handleLogin();
}

async function handleLogin() {
    console.log('handleLogin 被调用');
    const tokenInput = document.getElementById('token-input');
    if (!tokenInput) {
        console.error('找不到 token-input 元素');
        return;
    }

    const token = tokenInput.value.trim();
    if (!token) {
        showStatus('login-status', '请输入 Token', 'error');
        console.log('登录失败:Token 为空');
        return;
    }

    console.log('尝试登录,Token 长度:', token.length);

    try {
        console.log('发起登录请求...');
        const res = await fetch(`${API_BASE}/v1/user/`, {
            method: 'GET',
            headers: {
                'x-token': token,
                'x-platform': 'nieta-app/web',
                'Content-Type': 'application/json'
            },
            mode: 'cors',
            credentials: 'omit'
        });

        console.log('API 响应状态:', res.status);
        console.log('CORS 检查:', res.headers.get('Access-Control-Allow-Origin'));

        if (!res.ok) {
            let errorText = `HTTP ${res.status}`;
            try {
                const errorData = await res.json();
                errorText = errorData.message || errorData.detail || errorText;
            } catch (e) {}
            showStatus('login-status', `登录失败:${errorText}`, 'error');
            return;
        }

        const data = await res.json();
        console.log('登录成功,用户数据:', data);

        if (!data.id || !data.uuid) {
            showStatus('login-status', 'Token 验证失败:数据不完整', 'error');
            return;
        }

        saveToken(token);
        showStatus('login-status', '登录成功', 'success');

        // 设置用户信息
        userProfile = {
            name: data.nick_name || data.name || '用户',
            avatar: data.avatar_url || '',
            following: data.total_subscribes || 0,
            followers: data.total_fans || 0,
            energy: data.ap_info?.ap || 0,
            uuid: data.uuid
        };

        console.log('用户信息:', userProfile);
        updateProfileUI();

        // 更新账号历史
        updateAccountInHistory(token, userProfile);

        // 关闭登录窗口
        setTimeout(() => {
            const loginModal = document.getElementById('login-modal');
            if (loginModal) {
                loginModal.classList.remove('show');
            }
        }, 500);
    } catch (error) {
        console.error('登录失败:', error);
        showStatus('login-status', '登录失败:' + error.message, 'error');
    }
}

// ============ 标签搜索联想 ============

async function searchTags(keyword) {
    const token = getToken();
    if (!token) {
        console.log('搜索标签:没有 Token');
        return;
    }

    const suggestionsEl = document.getElementById('tag-suggestions');
    if (!suggestionsEl) return;

    console.log('搜索标签:', keyword);
    suggestionsEl.innerHTML = '';

    try {
        const all = [];

        // 搜索活动标签
        try {
            const activitiesRes = await fetch(`${API_BASE}/v1/activities`, {
                headers: { 'x-token': token, 'x-platform': 'nieta-app/web' }
            });
            console.log('活动 API 状态:', activitiesRes.status);
            if (activitiesRes.ok) {
                const activities = await activitiesRes.json();
                console.log('活动数量:', activities.length);
                const matched = activities
                    .filter(a => a.tag_name && a.tag_name.includes(keyword))
                    .map(a => ({
                        name: a.tag_name,
                        type: 'activity',
                        popularity: a.popularity || 0,
                        posts: a.participants_count || 0
                    }));
                console.log('匹配的活动:', matched.length);
                all.push(...matched);
            }
        } catch (e) {
            console.error('活动搜索失败:', e);
        }

        // 搜索空间标签(宽松匹配:只要包含搜索词中的任意字)
        try {
            const spacesRes = await fetch(`${API_BASE}/v1/configs/config?namespace=space&key=topic_tags_config`, {
                headers: { 'x-token': token, 'x-platform': 'nieta-app/web' }
            });
            console.log('空间 API 状态:', spacesRes.status);
            if (spacesRes.ok) {
                const spacesData = await spacesRes.json();
                const spacesConfig = JSON.parse(spacesData.value || '{}');
                console.log('空间配置项数:', Object.keys(spacesConfig).length);

                // 宽松匹配:标签名包含搜索词,或搜索词的每个字都出现在标签名中
                const matched = Object.entries(spacesConfig)
                    .filter(([name]) => {
                        // 精确包含
                        if (name.includes(keyword)) return true;
                        // 宽松匹配:搜索词的每个字都出现在标签名中(如"捏捏"匹配"捏 Ta 学院")
                        if (keyword.length >= 2) {
                            const allCharsMatch = keyword.split('').every(char => name.includes(char));
                            if (allCharsMatch) return true;
                        }
                        return false;
                    })
                    .map(([name, config]) => ({
                        name: name,
                        type: 'space',
                        popularity: 0,
                        posts: 0,
                        description: config.description
                    }));
                console.log('匹配的空间:', matched.length);
                all.push(...matched);
            }
        } catch (e) {
            console.error('空间搜索失败:', e);
        }

        // 按热度排序,取前 10 个
        all.sort((a, b) => (b.popularity || 0) - (a.popularity || 0));
        const top10 = all.slice(0, 10);

        console.log('最终结果:', top10.length, '个');

        if (top10.length === 0) {
            suggestionsEl.classList.remove('show');
            return;
        }

        top10.forEach(item => {
            const div = document.createElement('div');
            div.className = 'suggestion-item';
            div.innerHTML = `
                <div class="suggestion-name">${item.name}</div>
                <div class="suggestion-meta">
                    ${item.type === 'activity' ? '🔥 活动' : '📍 空间'}
                    ${item.popularity ? `· 热度:${item.popularity}` : ''}
                    ${item.posts ? `· 帖子:${item.posts}` : ''}
                </div>
            `;
            div.addEventListener('click', () => addTag(item));
            suggestionsEl.appendChild(div);
        });

        suggestionsEl.classList.add('show');
        fitSuggestions(suggestionsEl);
    } catch (error) {
        console.error('搜索失败:', error);
    }
}

// 点击外部关闭建议
function setupClickOutside() {
    document.addEventListener('click', (e) => {
        if (!e.target.closest('.search-box')) {
            document.querySelectorAll('.suggestions').forEach(s => s.classList.remove('show'));
        }
    });
}

// ============ 标签管理 ============

function addTag(tag) {
    const tags = getSavedTags();
    if (tags.some(t => t.name === tag.name)) return;

    tags.push(tag);
    saveTags(tags);
    renderTags();
    // 保存到历史记录
    saveTagToHistory(tag.name);
    renderTagHistory();
    document.getElementById('tag-search').value = '';
    document.getElementById('tag-suggestions').classList.remove('show');
}

// 手动添加标签(支持任意标签名)
function addTagManual(tagName) {
    const name = tagName.trim().replace(/^#/, ''); // 去掉 # 前缀
    if (!name) return;

    addTag({
        name: name,
        type: 'custom',
        popularity: 0,
        posts: 0
    });
}

function setupTagSearch() {
    const tagSearch = document.getElementById('tag-search');
    const addTagBtn = document.getElementById('add-tag-btn');

    if (!tagSearch) return;

    let tagDebounce = null;

    // 回车添加标签
    tagSearch.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
            e.preventDefault();
            const keyword = tagSearch.value.trim();
            if (keyword) {
                addTagManual(keyword);
            }
        }
    });

    // 点击添加按钮
    if (addTagBtn) {
        addTagBtn.addEventListener('click', () => {
            const keyword = tagSearch.value.trim();
            if (keyword) {
                addTagManual(keyword);
            }
        });
    }

    // 输入时搜索联想
    tagSearch.addEventListener('input', (e) => {
        const keyword = e.target.value.trim();
        clearTimeout(tagDebounce);

        if (keyword.length < 1) {
            document.getElementById('tag-suggestions').classList.remove('show');
            return;
        }

        tagDebounce = setTimeout(() => searchTags(keyword), 300);
    });
}

function removeTag(name) {
    const tags = getSavedTags().filter(t => t.name !== name);
    saveTags(tags);
    renderTags();
}

function renderTags() {
    const tags = getSavedTags();
    const container = document.getElementById('selected-tags');
    if (!container) return;

    container.innerHTML = tags.map(tag => {
        const currentPage = tagPageMap[tag.name] || 0;
        const canEdit = isPaused && isRunning;
        return `
            <div class="tag-item">
                <span>${tag.name}</span>
                <span class="tag-info">${tag.type === 'activity' ? '🔥' : tag.type === 'space' ? '📍' : '🏷️'} ${tag.popularity ? tag.popularity : ''}</span>
                <span class="tag-page">第 <input type="number" class="page-input" data-tag="${tag.name}" value="${currentPage}" min="0" ${canEdit ? '' : 'disabled'} /> 页</span>
                <button onclick="removeTag('${tag.name}')">×</button>
            </div>
        `;
    }).join('');

    // 绑定页码输入框事件
    if (isPaused && isRunning) {
        document.querySelectorAll('.page-input').forEach(input => {
            input.addEventListener('change', (e) => {
                const tagName = e.target.dataset.tag;
                const newPage = parseInt(e.target.value) || 0;
                tagPageMap[tagName] = newPage;

                // 通知 Worker
                if (likeWorker) {
                    likeWorker.postMessage({
                        action: 'updatePage',
                        payload: { tag: tagName, page: newPage }
                    });
                }

                log(`标签 #${tagName} 起始页改为第 ${newPage} 页`, 'success');
            });
        });
    }
}

// ============ 点赞功能 ============

// Worker 相关
let likeWorker = null;

function initWorker() {
    if (window.Worker) {
        likeWorker = new Worker('like-worker.js');
        likeWorker.onmessage = handleWorkerMessage;
        console.log('Worker 已初始化');
    } else {
        console.log('浏览器不支持 Worker,使用传统模式');
    }
}

function handleWorkerMessage(e) {
    const { type, message, level, stats, currentPage, tag, page } = e.data;

    switch (type) {
        case 'log':
            log(message, level);
            break;
        case 'progress':
            likeStats = stats;
            updateProgress(currentPage);
            break;
        case 'paused':
            log('已暂停', 'error');
            break;
        case 'resumed':
            log('继续点赞', 'success');
            break;
        case 'stopped':
            log('已终止', 'error');
            resetUI();
            break;
        case 'finished':
            likeStats = stats;
            log('所有标签已完成', 'success');
            resetUI();
            break;
        case 'pageUpdated':
            log(`标签 #${tag} 起始页改为第 ${page} 页`, 'success');
            break;
    }
}

function resetUI() {
    isRunning = false;
    syncNavBusy();
    isPaused = false;
    // 移除页按钮上的运行动效
    syncNavBusy();
    const startBtn = document.getElementById('start-like');
    const pauseBtn = document.getElementById('pause-like');
    if (startBtn) {
        startBtn.textContent = '开始';
        startBtn.disabled = false;
    }
    if (pauseBtn) {
        pauseBtn.disabled = true;
        pauseBtn.textContent = '暂停';
    }
    renderTags();
}

function setupLikeButtons() {
    const startBtn = document.getElementById('start-like');
    const pauseBtn = document.getElementById('pause-like');

    // 点赞速度滑块
    const likeSpeedSlider = document.getElementById('like-speed');
    const likeSpeedValue = document.getElementById('like-speed-value');

    if (likeSpeedSlider && likeSpeedValue) {
        // 从 localStorage 加载保存的速度
        const saved = localStorage.getItem('like_speed');
        if (saved) {
            likeSpeed = parseInt(saved, 10);
            likeSpeedSlider.value = likeSpeed;
            likeSpeedValue.textContent = likeSpeed + 'ms';
        }

        likeSpeedSlider.addEventListener('input', (e) => {
            likeSpeed = parseInt(e.target.value, 10);
            likeSpeedValue.textContent = likeSpeed + 'ms';
            localStorage.setItem('like_speed', likeSpeed);
        });
    }

    if (startBtn) {
        startBtn.addEventListener('click', () => {
            if (isRunning) {
                // 正在运行,点击是"终止"
                stopLiking();
            } else {
                // 未运行,点击是"开始"
                startLiking();
            }
        });
    }

    if (pauseBtn) {
        pauseBtn.addEventListener('click', () => {
            if (!isRunning) return;

            isPaused = !isPaused;

            syncNavBusy();
            pauseBtn.textContent = isPaused ? '继续' : '暂停';

            if (likeWorker) {
                likeWorker.postMessage({
                    action: isPaused ? 'pause' : 'resume'
                });
            }

            if (isPaused) {
                log('已暂停', 'error');
                renderTags(); // 暂停时重新渲染,启用页码编辑
            } else {
                log('继续点赞', 'success');
                renderTags(); // 继续时重新渲染,禁用页码编辑
            }
        });
    }
}

function startLiking() {
    const token = getToken();
    if (!token) {
        alert('请先登录');
        return;
    }

    const tags = getSavedTags();
    const users = selectedUsers;

    if (tags.length === 0 && users.length === 0) {
        alert('请先添加标签或用户');
        return;
    }

    isRunning = true;

    isPaused = false;
    // 离开点赞页时在页按钮上显示描心动效
    syncNavBusy();
    likeStats = {
        total: 0,
        byTag: {},
        startTime: Date.now(),
        lastIncrease: Date.now()
    };

    // 初始化标签
    tagPageMap = {};
    tagFinished = {};
    tags.forEach(tag => {
        likeStats.byTag[tag.name] = 0;
        tagFinished[tag.name] = false;
    });

    // 初始化用户
    userPageMap = {};
    userFinished = {};
    users.forEach(user => {
        likeStats.byTag[user.uuid] = 0;
        userFinished[user.uuid] = false;
        userPageMap[user.uuid] = 0;
    });

    // 重置日志标志
    tagsFinishedLogged = false;
    usersFinishedLogged = false;

    chartData = { labels: [], total: [], byTag: {} };
    tags.forEach(tag => {
        chartData.byTag[tag.name] = [];
    });
    users.forEach(user => {
        chartData.byTag[user.uuid] = [];
    });

    const startBtn = document.getElementById('start-like');
    const pauseBtn = document.getElementById('pause-like');
    if (startBtn) {
        startBtn.textContent = '终止';
        startBtn.disabled = false;
    }
    if (pauseBtn) pauseBtn.disabled = false;

    const logEl = document.getElementById('like-log');
    if (logEl) logEl.innerHTML = '';

    log('开始点赞', 'success');

    // 启动标签点赞(Worker)
    if (tags.length > 0) {
        if (likeWorker) {
            likeWorker.postMessage({
                action: 'start',
                payload: {
                    token: token,
                    tags: tags,
                    tagPageMap: {},
                    tagFinished: {},
                    likeStats: likeStats
                }
            });
        } else {
            startLikeLoop(tags);
        }
    }

    // 启动用户点赞
    if (users.length > 0) {
        startUserLikeLoop(users);
    }
}

function stopLiking() {
    isRunning = false;
    syncNavBusy();
    isPaused = false;
    syncNavBusy();

    if (likeWorker) {
        likeWorker.postMessage({ action: 'stop' });
    }

    const startBtn = document.getElementById('start-like');
    const pauseBtn = document.getElementById('pause-like');
    if (startBtn) {
        startBtn.textContent = '开始';
        startBtn.disabled = false;
    }
    if (pauseBtn) {
        pauseBtn.disabled = true;
        pauseBtn.textContent = '暂停';
    }

    // 保存点赞记录
    if (likeStats && likeStats.startTime && likeStats.total > 0) {
        const duration = Date.now() - likeStats.startTime;
        saveLikeRecord({
            startTime: likeStats.startTime,
            duration: duration,
            count: likeStats.total
        });
    }

    log('已终止', 'error');
}

async function startLikeLoop(tags) {
    // 初始化页码
    tags.forEach(tag => {
        if (tagPageMap[tag.name] === undefined) {
            tagPageMap[tag.name] = 0;
        }
    });

    while (isRunning) {
        // 暂停时等待
        if (isPaused) {
            await new Promise(r => setTimeout(r, 500));
            continue;
        }

        for (const tag of tags) {
            if (!isRunning) break;
            if (isPaused) break;

            // 如果这个标签已经完成,跳过
            if (tagFinished[tag.name]) continue;

            try {
                const currentPage = tagPageMap[tag.name] || 0;
                const stories = await getStories(tag.name, currentPage, 10);

                if (stories.length === 0) {
                    // 当前页没有作品,标记这个标签完成
                    tagFinished[tag.name] = true;
                    log(`#${tag.name} 已遍历完所有作品(第 ${currentPage} 页)`, 'info');

                    // 不在这里检查完成,让外层循环检查
                    continue;
                }

                let successCount = 0;
                for (const story of stories) {
                    if (!isRunning) break;
                    if (isPaused) break;

                    const result = await likeStory(story.storyId);
                    if (result.success) {
                        likeStats.total++;
                        likeStats.byTag[tag.name]++;
                        likeStats.lastIncrease = Date.now();
                        log(`✓ ${tag.name}: ${story.title || '无题'}`, 'success');
                        successCount++;
                    } else {
                        log(`✗ ${tag.name}: ${result.error}`, 'error');
                    }

                    updateProgress();
                    await new Promise(r => setTimeout(r, likeSpeed));
                }

                // 翻到下一页(限制最大页码为 999,即第 1000 页)
                const nextPage = currentPage + 1;
                if (nextPage >= 1000) {
                    // 已达到最大页码,标记这个标签完成
                    tagFinished[tag.name] = true;
                    log(`#${tag.name} 已达到最大页码限制(1000 页)`, 'info');
                } else {
                    tagPageMap[tag.name] = nextPage;
                    log(`#${tag.name} 第${currentPage + 1}页处理完成,翻到第${currentPage + 2}页`);
                }
            } catch (error) {
                log(`#${tag.name}: ${error.message}`, 'error');
            }
        }

        // 检查是否所有标签都完成了
        const unfinishedTagsCheck = tags.filter(t => !tagFinished[t.name]);
        if (unfinishedTagsCheck.length === 0 && tags.length > 0) {
            // 所有标签都完成了,检查用户
            const unfinishedUsers = selectedUsers.filter(u => !userFinished[u.uuid]);
            if (unfinishedUsers.length === 0) {
                // 所有任务都完成了
                isRunning = false;
                syncNavBusy();
                log('所有任务已完成', 'success');
                stopLiking();
                break;
            } else {
                // 还有用户在跑
                if (!tagsFinishedLogged) {
                    // except-users 模式下,显示深蓝色日志
                    if (timeoutScope === 'except-users') {
                        log('标签进程结束,用户进程继续', 'warning');
                    } else {
                        log('所有标签已完成,等待用户进程...', 'info');
                    }
                    tagsFinishedLogged = true;
                }
                // except-users 模式下,标签循环可以退出了,让用户循环继续
                if (timeoutScope === 'except-users') {
                    return; // 直接返回,不执行函数末尾的重置代码
                }
            }
        } else {
            // 还有标签在跑,重置标志
            tagsFinishedLogged = false;
        }

        // 检查超时(根据设置)- 只针对标签
        const timeoutMs = timeoutDuration * 60 * 1000;
        const noGrowthTime = Date.now() - likeStats.lastIncrease;

        if (timeoutDuration > 0 && noGrowthTime > timeoutMs) {
            if (timeoutScope === 'all') {
                // 整体:标签超时就停止整个进程
                isRunning = false;
                syncNavBusy();
                log(`⚠️ ${timeoutDuration}分钟无增长,已停止`, 'error');
                stopLiking();
                break;
            } else if (timeoutScope === 'except-users') {
                // 除用户:标签超时就停止标签,但用户继续跑
                log(`⚠️ 标签 ${timeoutDuration}分钟无增长,停止标签进程,用户继续`, 'error');
                // 标记所有标签完成
                tags.forEach(t => tagFinished[t.name] = true);
                // 检查用户是否也完成了
                const unfinishedUsers = selectedUsers.filter(u => !userFinished[u.uuid]);
                if (unfinishedUsers.length === 0) {
                    // 用户也完成了,停止整个进程
                    isRunning = false;
                    syncNavBusy();
                    log('所有任务已完成', 'success');
                    stopLiking();
                    break;
                }
                // 用户还在跑,直接返回,让用户循环继续
                log('标签进程结束,用户进程继续', 'warning');
                return;
            }
            // except-tags: 标签不检查超时,继续跑
        }

        await new Promise(r => setTimeout(r, 1000));
    }

    // 真正结束时重置按钮
    isRunning = false;
    syncNavBusy();
    const startBtn = document.getElementById('start-like');
    const pauseBtn = document.getElementById('pause-like');
    if (startBtn) {
        startBtn.textContent = '开始';
        startBtn.disabled = false;
    }
    if (pauseBtn) {
        pauseBtn.disabled = true;
        pauseBtn.textContent = '暂停';
    }
}

async function getStories(hashtag, page = 0, size = 10) {
    const token = getToken();
    const res = await fetch(`${API_BASE}/v1/hashtag/${encodeURIComponent(hashtag)}/stories?page_index=${page}&page_size=${size}`, {
        headers: { 'x-token': token, 'x-platform': 'nieta-app/web' }
    });
    if (!res.ok) {
        const errorData = await res.json().catch(() => ({}));
        throw new Error(errorData.message || `HTTP ${res.status}`);
    }
    const data = await res.json();
    const list = data.list || [];
    console.log('获取作品:', hashtag, '页码', page, '返回', list.length, '个');
    // 返回 storyId 字段
    return list.map(item => ({
        storyId: item.storyId,
        title: item.name,
        likeCount: item.likeCount,
        user_nick_name: item.user_nick_name
    }));
}

async function startUserLikeLoop(users) {
    // 初始化页码
    users.forEach(user => {
        if (userPageMap[user.uuid] === undefined) {
            userPageMap[user.uuid] = 0;
        }
    });

    while (isRunning) {
        // 暂停时等待
        if (isPaused) {
            await new Promise(r => setTimeout(r, 500));
            continue;
        }

        for (const user of users) {
            if (!isRunning) break;
            if (isPaused) break;

            // 如果这个用户已经完成,跳过
            if (userFinished[user.uuid]) continue;

            try {
                const currentPage = userPageMap[user.uuid] || 0;
                const stories = await getUserStories(user.uuid, currentPage, 20);

                if (stories.length === 0) {
                    // 当前页没有作品,标记这个用户完成
                    userFinished[user.uuid] = true;
                    log(`@${user.name} 已遍历完所有作品(第 ${currentPage} 页)`, 'info');

                    // 不在这里检查完成,让外层循环检查
                    continue;
                }

                let successCount = 0;
                for (const story of stories) {
                    if (!isRunning) break;
                    if (isPaused) break;

                    const result = await likeStory(story.storyId);
                    if (result.success) {
                        likeStats.total++;
                        likeStats.byTag[user.uuid]++;
                        likeStats.lastIncrease = Date.now();
                        const storyTitle = story.name || story.title || '无题';
                        log(`✓ @${user.name}: ${storyTitle}`, 'success');
                        successCount++;
                    } else {
                        log(`✗ @${user.name}: ${result.error}`, 'error');
                    }

                    updateProgress();
                    await new Promise(r => setTimeout(r, likeSpeed));
                }

                // 检查是否是最后一页(返回数量 < 20)或达到最大页码
                if (stories.length < 20 || currentPage + 1 >= 1000) {
                    // 最后一页了,标记完成
                    userFinished[user.uuid] = true;
                    if (currentPage + 1 >= 1000) {
                        log(`@${user.name} 已达到最大页码限制(1000 页)`, 'info');
                    } else {
                        log(`@${user.name} 已遍历完所有作品(第 ${currentPage + 1} 页,共${stories.length}个)`, 'info');
                    }
                } else {
                    // 还有更多页,继续翻
                    userPageMap[user.uuid] = currentPage + 1;
                    log(`@${user.name} 第${currentPage + 1}页处理完成,翻到第${currentPage + 2}页`);
                }
            } catch (error) {
                log(`@${user.name}: ${error.message}`, 'error');
            }
        }

        // 检查是否所有任务都完成了(标签 + 用户)
        const tags = getSavedTags();
        const unfinishedTags = tags.filter(t => !tagFinished[t.name]);
        const unfinishedUsers = users.filter(u => !userFinished[u.uuid]);

        if (unfinishedTags.length === 0 && unfinishedUsers.length === 0) {
            isRunning = false;
            syncNavBusy();
            log('所有任务已完成', 'success');
            stopLiking();
            break;
        }

        // 检查超时(根据设置)- 只针对用户
        const timeoutMs = timeoutDuration * 60 * 1000;
        const noGrowthTime = Date.now() - likeStats.lastIncrease;

        if (timeoutDuration > 0 && noGrowthTime > timeoutMs) {
            if (timeoutScope === 'all') {
                // 整体:用户超时就停止整个进程
                isRunning = false;
                syncNavBusy();
                log(`⚠️ ${timeoutDuration}分钟无增长,已停止`, 'error');
                stopLiking();
                break;
            } else if (timeoutScope === 'except-tags') {
                // 除标签:用户超时就停止用户,但标签继续跑
                log(`⚠️ 用户 ${timeoutDuration}分钟无增长,停止用户进程,标签继续`, 'error');
                // 标记所有用户完成
                users.forEach(u => userFinished[u.uuid] = true);
                // 检查标签是否也完成了
                const unfinishedTags = tags.filter(t => !tagFinished[t.name]);
                if (unfinishedTags.length === 0) {
                    // 标签也完成了,停止整个进程
                    isRunning = false;
                    syncNavBusy();
                    log('所有任务已完成', 'success');
                    stopLiking();
                    break;
                }
                // 标签还在跑,继续循环
                continue;
            }
            // except-users: 用户不检查超时,继续跑
        }

        // 检查是否所有用户都完成了
        if (unfinishedUsers.length === 0 && users.length > 0) {
            if (unfinishedTagsCheck.length === 0) {
                // 所有任务都完成了
                isRunning = false;
                syncNavBusy();
                log('所有任务已完成', 'success');
                stopLiking();
                break;
            } else {
                // 还有标签在跑
                if (!usersFinishedLogged) {
                    // except-tags 模式下,显示深蓝色日志
                    if (timeoutScope === 'except-tags') {
                        log('用户进程结束,标签进程继续', 'warning');
                    } else {
                        log('所有用户已完成,等待标签进程...', 'info');
                    }
                    usersFinishedLogged = true;
                }
                // except-tags 模式下,用户循环可以退出了,让标签循环继续
                if (timeoutScope === 'except-tags') {
                    return; // 直接返回,不执行函数末尾的重置代码
                }
            }
        } else {
            // 还有用户在跑,重置标志
            usersFinishedLogged = false;
        }

        await new Promise(r => setTimeout(r, 1000));
    }

    // 真正结束时重置按钮
    isRunning = false;
    syncNavBusy();
    const startBtn = document.getElementById('start-like');
    const pauseBtn = document.getElementById('pause-like');
    if (startBtn) {
        startBtn.textContent = '开始';
        startBtn.disabled = false;
    }
    if (pauseBtn) {
        pauseBtn.disabled = true;
        pauseBtn.textContent = '暂停';
    }
}

async function likeStory(uuid) {
    const token = getToken();
    if (!token) {
        return { success: false, error: '未登录' };
    }

    if (!uuid) {
        return { success: false, error: '作品 ID 为空' };
    }

    console.log('点赞故事:', uuid);

    try {
        const res = await fetch(`${API_BASE}/v1/story/story-like`, {
            method: 'PUT',
            headers: {
                'x-token': token,
                'x-platform': 'nieta-app/web',
                'Content-Type': 'application/json'
            },
            body: JSON.stringify({ storyId: uuid, is_cancel: false })
        });

        console.log('点赞响应状态:', res.status);

        if (res.ok) {
            return { success: true };
        }

        // 获取详细错误
        let errorText = `HTTP ${res.status}`;
        try {
            const errorData = await res.json();
            errorText = errorData.message || errorData.detail || errorText;
            console.log('点赞错误详情:', errorText);
        } catch (e) {
            console.log('无法解析错误响应');
        }

        return { success: false, error: errorText, status: res.status };
    } catch (error) {
        console.error('点赞异常:', error);
        return { success: false, error: error.message || '网络错误' };
    }
}

function log(message, type = '') {
    const logEl = document.getElementById('like-log');
    if (!logEl) return;
    const time = new Date().toLocaleTimeString('zh-CN');
    logEl.innerHTML += `<div class="log-item ${type}">[${time}] ${message}</div>`;

    // 限制只显示最新 100 条,避免卡顿
    const items = logEl.querySelectorAll('.log-item');
    if (items.length > 100) {
        items[0].remove();
    }

    logEl.scrollTop = logEl.scrollHeight;
}

function updateProgress() {
    const elapsed = Math.floor((Date.now() - likeStats.startTime) / 1000);

    const progressEl = document.getElementById('like-progress');
    if (!progressEl) return;

    let html = `<div class="progress-item"><span>总赞数</span><span>${likeStats.total}</span></div>`;
    html += `<div class="progress-item"><span>运行时间</span><span>${elapsed}s</span></div>`;

    // 显示标签进度
    const tags = getSavedTags();
    tags.forEach(tag => {
        html += `<div class="progress-item"><span>#${tag.name}</span><span>${likeStats.byTag[tag.name] || 0}</span></div>`;
    });

    // 显示用户进度
    selectedUsers.forEach(user => {
        html += `<div class="progress-item"><span>@${user.name}</span><span>${likeStats.byTag[user.uuid] || 0}</span></div>`;
    });

    progressEl.innerHTML = html;

    // 更新图表数据
    if (elapsed % 5 === 0) {
        chartData.labels.push(elapsed);
        chartData.total.push(likeStats.total);
        tags.forEach(tag => {
            if (!chartData.byTag[tag.name]) chartData.byTag[tag.name] = [];
            chartData.byTag[tag.name].push(likeStats.byTag[tag.name] || 0);
        });
        selectedUsers.forEach(user => {
            if (!chartData.byTag[user.uuid]) chartData.byTag[user.uuid] = [];
            chartData.byTag[user.uuid].push(likeStats.byTag[user.uuid] || 0);
        });
        renderChart();
    }
}

function renderChart() {
    const chartEl = document.getElementById('like-chart');
    if (!chartEl) return;
    if (chartData.labels.length < 2) {
        chartEl.innerHTML = '<div style="color:#86868b;text-align:center;padding:2rem">数据收集中...</div>';
        return;
    }

    const maxVal = Math.max(...chartData.total);
    const height = 150;
    const width = chartEl.clientWidth || 300;

    let svg = `<svg width="100%" height="${height + 40}" viewBox="0 0 ${width} ${height + 40}">`;

    // 坐标轴
    svg += `<line x1="30" y1="10" x2="30" y2="${height + 10}" stroke="#e5e5e5" />`;
    svg += `<line x1="30" y1="${height + 10}" x2="${width - 10}" y2="${height + 10}" stroke="#e5e5e5" />`;

    // 绘制总数线
    const points = chartData.total.map((val, i) => {
        const x = 30 + (i / (chartData.total.length - 1)) * (width - 40);
        const y = height + 10 - (val / maxVal) * height;
        return `${x},${y}`;
    }).join(' ');

    svg += `<polyline points="${points}" fill="none" stroke="#0071e3" stroke-width="2" />`;

    // 标注
    svg += `<text x="10" y="20" font-size="10" fill="#86868b">${maxVal}</text>`;
    svg += `<text x="10" y="${height + 10}" font-size="10" fill="#86868b">0</text>`;

    svg += '</svg>';
    chartEl.innerHTML = svg;
}

// ============ 热度排行 ============

function setupRanking() {
    const loadBtn = document.getElementById('load-ranking');
    if (loadBtn) {
        loadBtn.addEventListener('click', loadRanking);
    }
}

async function loadRanking() {
    const token = getToken();
    if (!token) {
        alert('请先登录');
        return;
    }

    const listEl = document.getElementById('ranking-list');
    if (!listEl) return;

    listEl.textContent = '加载中...';

    try {
        // 获取活动
        const activitiesRes = await fetch(`${API_BASE}/v1/activities`, {
            headers: { 'x-token': token, 'x-platform': 'nieta-app/web' }
        });
        const activities = await activitiesRes.json();

        // 获取空间
        const spacesRes = await fetch(`${API_BASE}/v1/configs/config?namespace=space&key=topic_tags_config`, {
            headers: { 'x-token': token, 'x-platform': 'nieta-app/web' }
        });
        const spacesData = await spacesRes.json();
        const spacesConfig = JSON.parse(spacesData.value || '{}');

        // 获取每个空间的帖子数量作为热度
        const spacesWithPosts = await Promise.all(
            Object.entries(spacesConfig).map(async ([name, config]) => {
                try {
                    const res = await fetch(`${API_BASE}/v1/hashtag/${encodeURIComponent(name)}/stories?page_index=0&page_size=1`, {
                        headers: { 'x-token': token, 'x-platform': 'nieta-app/web' }
                    });
                    if (res.ok) {
                        const data = await res.json();
                        const total = data.total || 0;
                        return {
                            tag_name: name,
                            popularity: total,
                            participants_count: total,
                            type: 'space',
                            description: config.description
                        };
                    }
                } catch (e) {
                    console.error('获取空间热度失败:', name, e);
                }
                return {
                    tag_name: name,
                    popularity: 0,
                    participants_count: 0,
                    type: 'space',
                    description: config.description
                };
            })
        );

        // 合并排序
        const all = [
            ...activities.map(a => ({ ...a, type: 'activity' })),
            ...spacesWithPosts
        ].sort((a, b) => (b.popularity || 0) - (a.popularity || 0));

        const top20 = all.slice(0, 20);

        listEl.innerHTML = top20.map((item, i) => `
            <div class="ranking-item">
                <div class="ranking-info">
                    <div class="ranking-name" onclick="addTag({name:'${item.tag_name}',type:'${item.type}',popularity:${item.popularity || 0}})">${i + 1}. ${item.tag_name}</div>
                    <div class="ranking-meta">
                        ${item.type === 'activity' ? '🔥 活动' : '📍 空间'}
                        ${item.popularity ? `· 热度:${item.popularity}` : ''}
                    </div>
                </div>
                <div class="ranking-hot">${item.popularity ? '🔥 ' + item.popularity : '-'}</div>
                <button class="ranking-add" onclick="addTag({name:'${item.tag_name}',type:'${item.type}',popularity:${item.popularity || 0}})">+</button>
            </div>
        `).join('');
    } catch (error) {
        listEl.textContent = '加载失败:' + error.message;
    }
}

// 建议列表定位：空间不够时向上展开，并把高度限制在视口内，避免被底部截断
function fitSuggestions(el) {
    if (!el || !el.parentElement) return;
    el.classList.remove('is-up');
    el.style.maxHeight = '';
    const box = el.parentElement.getBoundingClientRect();
    const margin = 16;
    const preferred = 320;
    const spaceBelow = window.innerHeight - box.bottom - margin;
    const spaceAbove = box.top - margin;
    if (spaceBelow < preferred && spaceAbove > spaceBelow) {
        el.classList.add('is-up');
        el.style.maxHeight = Math.max(140, Math.min(preferred, spaceAbove)) + 'px';
    } else {
        el.style.maxHeight = Math.max(140, Math.min(preferred, spaceBelow)) + 'px';
    }
}

// ============ UUID 查询 ============

let uuidDebounce = null;
function setupUUIDSearch() {
    const uuidSearch = document.getElementById('uuid-search');
    if (!uuidSearch) return;

    console.log('UUID 搜索初始化完成');

    uuidSearch.addEventListener('input', (e) => {
        const keyword = e.target.value.trim();
        clearTimeout(uuidDebounce);

        console.log('UUID 搜索输入:', keyword);

        if (keyword.length < 1) {
            document.getElementById('uuid-suggestions').classList.remove('show');
            return;
        }

        // 100ms 就开始搜索,更快响应
        uuidDebounce = setTimeout(() => {
            console.log('开始 UUID 搜索:', keyword);
            searchUUID(keyword);
        }, 100);
    });
}

async function searchUUID(keyword) {
    const token = getToken();
    if (!token) {
        console.log('UUID 搜索:没有 Token');
        return;
    }

    const suggestionsEl = document.getElementById('uuid-suggestions');
    if (!suggestionsEl) {
        console.log('UUID 搜索:suggestions 元素不存在');
        return;
    }

    console.log('开始搜索 UUID:', keyword);
    suggestionsEl.innerHTML = '';

    if (keyword.length < 1) {
        suggestionsEl.classList.remove('show');
        return;
    }

    try {
        const all = [];
        const headers = { 'x-token': token, 'x-platform': 'nieta-app/web' };

        // 按名称模糊搜索：角色 + 元素各查一轮。
        // 注意 parent-search 的 keywords 只匹配名称（传 UUID 永远 0 条），
        // sort_scheme 只能是 best（exact 为全名精确，省略或其它值服务端直接返回 total=0）
        for (const [parentType, label] of [['oc', '角色'], ['elementum', '元素']]) {
            try {
                const url = `${API_BASE}/v2/travel/parent-search?keywords=${encodeURIComponent(keyword)}&page_index=0&page_size=20&parent_type=${parentType}&sort_scheme=best`;
                const res = await fetch(url, { headers });
                if (!res.ok) continue;
                const data = await res.json();
                const list = data.list || [];
                console.log(label + '搜索结果:', list.length);
                all.push(...list.map(item => ({ ...item, searchType: label })));
            } catch (e) {
                console.error(label + '搜索失败:', e);
            }
        }

        // 去重（同一个 UUID 只留一条）
        const seen = new Set();
        const unique = all.filter(item => {
            if (!item || !item.uuid || seen.has(item.uuid)) return false;
            seen.add(item.uuid);
            return true;
        });
        const top20 = unique.slice(0, 20);

        console.log('UUID 搜索最终结果:', top20.length, '个');

        if (top20.length === 0) {
            suggestionsEl.classList.remove('show');
            return;
        }

        const esc = (value) => String(value == null ? '' : value).replace(/[&<>"']/g, (ch) => ({
            '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
        }[ch]));

        top20.forEach(item => {
            const div = document.createElement('div');
            div.className = 'suggestion-item';
            div.innerHTML = `
                <div class="suggestion-name">${esc(item.name || '（未命名）')}</div>
                <div class="suggestion-meta">${item.searchType} · ${esc(item.uuid)}</div>
            `;
            div.addEventListener('click', () => {
                const resultEl = document.getElementById('uuid-result');
                if (resultEl) {
                    const avatarRaw = item.config && item.config.avatar_img;
                    const avatarSrc = avatarRaw
                        ? (avatarRaw.indexOf('http') === 0 || avatarRaw.indexOf('data:') === 0
                            ? avatarRaw
                            : 'https://oss.talesofai.cn/picture/' + avatarRaw)
                        : '';
                    resultEl.innerHTML = `
                        <div class="uuid-result-card">
                            ${avatarSrc ? `<img class="uuid-result-avatar" src="${esc(avatarSrc)}" alt="" onerror="this.style.display='none'" />` : ''}
                            <div class="uuid-result-main">
                                <div class="uuid-result-head">
                                    <span class="uuid-result-name">${esc(item.name || '（未命名）')}</span>
                                    <span class="uuid-result-type">${item.searchType}</span>
                                    <button class="btn-copy-uuid" data-uuid="${esc(item.uuid)}">复制</button>
                                </div>
                                <code class="uuid-result-code">${esc(item.uuid)}</code>
                            </div>
                        </div>
                    `;

                    // 绑定复制按钮
                    const copyBtn = resultEl.querySelector('.btn-copy-uuid');
                    if (copyBtn) {
                        copyBtn.addEventListener('click', async () => {
                            try {
                                await navigator.clipboard.writeText(item.uuid);
                                copyBtn.textContent = '✓ 已复制';
                                setTimeout(() => copyBtn.textContent = '复制', 2000);
                            } catch (e) {
                                copyBtn.textContent = '复制失败';
                            }
                        });
                    }
                }
                suggestionsEl.classList.remove('show');
            });
            suggestionsEl.appendChild(div);
        });

        suggestionsEl.classList.add('show');
        fitSuggestions(suggestionsEl);
    } catch (error) {
        console.error('搜索失败:', error);
    }
}

// ============ 热门标签 ============

async function loadHotTags() {
    const token = getToken();
    if (!token) return;

    const container = document.getElementById('hot-tags');
    if (!container) return;

    try {
        // 从活动列表获取热门标签
        const activitiesRes = await fetch(`${API_BASE}/v1/activities`, {
            headers: { 'x-token': token, 'x-platform': 'nieta-app/web' }
        });

        if (!activitiesRes.ok) return;

        const activities = await activitiesRes.json();

        // 按热度排序,取前 15 个
        const hotTags = activities
            .filter(a => a.popularity && a.popularity > 10000)
            .sort((a, b) => b.popularity - a.popularity)
            .slice(0, 15);

        // 添加常用用户标签
        const commonTags = [
            { name: '捏捏', popularity: 999999 },
            { name: '捏捏茶馆', popularity: 888888 },
            { name: 'OC', popularity: 777777 },
            { name: '原创', popularity: 666666 }
        ];

        const allTags = [...commonTags, ...hotTags.map(a => ({ name: a.tag_name, popularity: a.popularity }))];

        container.innerHTML = allTags.map(tag => `
            <div class="hot-tag-item" data-name="${tag.name}">
                <span class="fire">🔥</span>
                <span>${tag.name}</span>
            </div>
        `).join('');

        // 绑定点击事件
        container.querySelectorAll('.hot-tag-item').forEach(item => {
            item.addEventListener('click', () => {
                const name = item.getAttribute('data-name');
                addTagManual(name);
            });
        });
    } catch (error) {
        console.error('加载热门标签失败:', error);
    }
}

// ============ 签到 ============

function setupCheckin() {
    const checkinBtn = document.getElementById('checkin-btn');
    const refreshProfileBtn = document.getElementById('refresh-profile-btn');

    if (checkinBtn) {
        checkinBtn.addEventListener('click', async () => {
            const token = getToken();
            if (!token) {
                showStatus('checkin-status', '请先登录', 'error');
                return;
            }

            checkinBtn.disabled = true;
            checkinBtn.textContent = '签到中...';

            try {
                const res = await fetch(`${API_BASE}/v1/checkin/manual`, {
                    method: 'POST',
                    headers: {
                        'x-token': token,
                        'x-platform': 'nieta-app/web'
                    }
                });

                if (res.ok) {
                    showStatus('checkin-status', '✓ 签到成功', 'success');
                } else {
                    const data = await res.json();
                    showStatus('checkin-status', '签到失败:' + (data.message || '未知错误'), 'error');
                }
            } catch (error) {
                showStatus('checkin-status', '签到失败:' + error.message, 'error');
            } finally {
                checkinBtn.disabled = false;
                checkinBtn.textContent = '签到';
            }
        });
    }

    // 刷新用户数据按钮
    if (refreshProfileBtn) {
        refreshProfileBtn.addEventListener('click', async () => {
            const token = getToken();
            if (!token) {
                showStatus('checkin-status', '请先登录', 'error');
                return;
            }

            // 旋转图标
            const icon = refreshProfileBtn.querySelector('.refresh-icon');
            if (icon) {
                icon.style.transform = 'rotate(360deg)';
            }

            try {
                await loadUserProfile();
                showStatus('checkin-status', '✓ 数据已刷新', 'success');
                setTimeout(() => {
                    showStatus('checkin-status', '', '');
                }, 2000);
            } catch (error) {
                showStatus('checkin-status', '刷新失败:' + error.message, 'error');
            } finally {
                // 重置图标
                if (icon) {
                    icon.style.transform = 'rotate(0deg)';
                }
            }
        });
    }

}

// ============ 多账号签到 ============

// 服务端对「今天已经签过」的提示语各版本不一样，这里统一当作成功
const CHECKIN_ALREADY_RE = /已签到|已经签到|重复签到|今日已签|already/i;

// 取一个账号在提示语里好认的名字
function checkinAccountLabel(acc, index) {
    const name = String((acc && acc.userId) || '').trim();
    // 登录成功后写入的是昵称；没拿到昵称时是 token 前 8 位加省略号，这种就不当名字用
    if (name && !/\.\.\.$/.test(name)) return name;
    return '账号 ' + (index + 1);
}

// 多账号签到要覆盖的账号：快捷登录里保存的全部 token，去重，当前账号也带上
function collectCheckinAccounts() {
    const accounts = getAccountHistory().filter(acc => acc && typeof acc.token === 'string' && acc.token.length > 20);
    const seen = new Set();
    const list = [];
    accounts.forEach(acc => {
        if (seen.has(acc.token)) return;
        seen.add(acc.token);
        list.push(acc);
    });
    const current = getToken();
    if (current && !seen.has(current)) {
        list.push({ token: current, userId: (userProfile && userProfile.name) || '' });
    }
    return list;
}

// 单个账号签到
async function checkinWithToken(token) {
    try {
        const res = await fetch(`${API_BASE}/v1/checkin/manual`, {
            method: 'POST',
            headers: {
                'x-token': token,
                'x-platform': 'nieta-app/web'
            }
        });
        let data = null;
        try {
            data = await res.json();
        } catch (e) {}
        const message = (data && (data.message || data.detail)) || '';
        if (res.ok) return { ok: true, already: false, message: message };
        if (CHECKIN_ALREADY_RE.test(message)) return { ok: true, already: true, message: message };
        return { ok: false, message: message || ('HTTP ' + res.status) };
    } catch (error) {
        return { ok: false, message: error.message };
    }
}

let multiCheckinBusy = false;

// 多账号签到的结果条：第一行是结论，第二行是明细
function renderMultiCheckinStatus(head, detail, type) {
    const el = document.getElementById('multi-checkin-status');
    if (!el) return;
    el.className = 'status ' + (type || '');
    el.textContent = '';
    const headEl = document.createElement('span');
    headEl.className = 'multi-checkin-head';
    headEl.textContent = head;
    el.appendChild(headEl);
    if (detail) {
        const detailEl = document.createElement('span');
        detailEl.className = 'multi-checkin-detail';
        detailEl.textContent = detail;
        el.appendChild(detailEl);
    }
}

function setupMultiCheckin() {
    const btn = document.getElementById('multi-checkin-btn');
    if (!btn) return;

    btn.addEventListener('click', async () => {
        if (multiCheckinBusy) return;

        const accounts = collectCheckinAccounts();
        if (!accounts.length) {
            renderMultiCheckinStatus('快捷登录里还没有保存的账号', '先在登录窗口里登录一次，账号就会留在这里', 'warning');
            return;
        }

        multiCheckinBusy = true;
        btn.disabled = true;
        const originalLabel = btn.textContent.trim();
        let okCount = 0;
        let alreadyCount = 0;
        const failed = [];

        try {
            for (let i = 0; i < accounts.length; i++) {
                const acc = accounts[i];
                const label = checkinAccountLabel(acc, i);
                btn.textContent = `签到中 ${i + 1}/${accounts.length}…`;
                renderMultiCheckinStatus('正在为 ' + label + ' 签到…', (i + 1) + ' / ' + accounts.length, '');

                const result = await checkinWithToken(acc.token);
                if (result.ok) {
                    okCount++;
                    if (result.already) alreadyCount++;
                } else {
                    failed.push(label + '（' + result.message + '）');
                }
            }

            if (!failed.length) {
                renderMultiCheckinStatus('✓ ' + okCount + ' 个账号签到成功', alreadyCount ? alreadyCount + ' 个今日已经签过' : '', 'success');
                showToast('✓ ' + okCount + ' 个账号签到成功');
            } else if (okCount > 0) {
                renderMultiCheckinStatus(
                    '✓ ' + okCount + ' 个账号签到成功',
                    (alreadyCount ? alreadyCount + ' 个今日已经签过 · ' : '') + failed.length + ' 个失败：' + failed.join('、'),
                    'warning'
                );
                showToast('✓ ' + okCount + ' 个账号签到成功 · ' + failed.length + ' 个失败');
            } else {
                renderMultiCheckinStatus('签到失败', failed.join('、'), 'error');
                showToast('签到失败：' + failed.length + ' 个账号');
            }
        } finally {
            multiCheckinBusy = false;
            btn.disabled = false;
            btn.textContent = originalLabel;
        }
    });
}

// ============ 数据统计 ============

let currentStatsType = 'fans'; // 当前统计类型:fans, like, inherit
let statsChart = null; // Chart.js 实例

// 按日期分组统计
function groupByDate(list, dateField = 'ctime') {
    const stats = {};
    list.forEach(item => {
        const date = item[dateField].split(' ')[0]; // "2026-05-16"
        if (!stats[date]) stats[date] = 0;
        stats[date]++;
    });
    return stats;
}

// 获取指定天数的数据
function filterByRange(list, days, dateField = 'ctime') {
    if (days === 'all') return list;

    // 获取当前中国时间的日期字符串
    const now = new Date();
    const chinaNow = new Date(now.getTime() + 8 * 60 * 60 * 1000); // UTC+8
    const todayStr = chinaNow.toISOString().split('T')[0]; // "2026-05-17"

    const cutoffDays = parseInt(days);
    const cutoffDate = new Date(chinaNow);
    cutoffDate.setDate(cutoffDate.getDate() - cutoffDays);
    cutoffDate.setHours(0, 0, 0, 0);
    const cutoffStr = cutoffDate.toISOString().split('T')[0]; // "2026-05-16"

    console.log(`[filterByRange] todayStr=${todayStr}, cutoffStr=${cutoffStr}, days=${days}`);

    return list.filter(item => {
        // 直接比较日期字符串 "2026-05-16" >= "2026-05-16"
        const itemDateStr = item[dateField].split(' ')[0]; // "2026-05-15"
        return itemDateStr >= cutoffStr;
    });
}

// 加载统计数据
// 加载统计数据(优化:按时间范围提前停止)
async function loadStatsData(type, days) {
    const token = getToken();
    if (!token) {
        alert('请先登录');
        return null;
    }

    let section;
    if (type === 'fans') section = 'SEC_SUBSCRIBE';
    else if (type === 'like') section = 'SEC_LIKE';
    else if (type === 'inherit') section = 'SEC_INTERACTS';

    // 计算截止日期(用于提前停止)- 使用中国时间
    let cutoffDate = null;
    let cutoffStr = null;
    if (days !== 'all') {
        const now = new Date();
        const chinaNow = new Date(now.getTime() + 8 * 60 * 60 * 1000); // UTC+8
        cutoffDate = new Date(chinaNow);
        cutoffDate.setDate(cutoffDate.getDate() - parseInt(days));
        cutoffDate.setHours(0, 0, 0, 0);
        cutoffStr = cutoffDate.toISOString().split('T')[0]; // "2026-05-15"
        console.log(`截止日期字符串:${cutoffStr}`);
    }

    try {
        const allData = [];
        let pageIndex = 1;
        let hasMore = true;
        let apiTotal = 0;

        console.log(`开始加载 ${type} 数据,section=${section}, days=${days}`);
        if (cutoffDate) {
            console.log(`截止日期:${cutoffDate.toISOString()}`);
        }

        // 智能 page_size 策略(基于测试结果):
        // page_size <= 3: 实时数据(当天)
        // page_size 5-10: 滞后 1 天
        // page_size 20: 滞后 2 天
        // page_size >= 50: 严重滞后
        let pageSize = 3; // 第 1 页用 page_size=3 获取实时数据
        let useRealTime = true; // 是否使用实时模式

        while (hasMore && pageIndex <= 500) {
            console.log(`准备请求第 ${pageIndex} 页,pageSize=${pageSize}, hasMore=${hasMore}`);
            // 添加时间戳 + 随机数参数,绕过 API 缓存
            const url = `${API_BASE}/v1/message/message-list?section=${section}&page_index=${pageIndex}&page_size=${pageSize}&_t=${Date.now()}_&r=${Math.random()}`;

            const res = await fetch(url, {
                headers: {
                    'x-token': token,
                    'x-platform': 'nieta-app/web',
                    'x-app-bundle-version': '6.11.5',
                    'x-nieta-app-version': '6.11.5',
                    'x-teen-mode': '0',
                    'device-id': '7545220721081910273',
                    'Cache-Control': 'no-cache, no-store, must-revalidate',
                    'Pragma': 'no-cache',
                    'Expires': '0'
                },
                cache: 'no-store' // 禁用浏览器缓存
            });

            if (!res.ok) {
                console.error(`请求失败:${res.status}`);
                const errorText = await res.text();
                console.error(`错误详情:${errorText}`);
                break;
            }

            const data = await res.json();
            console.log(`第 ${pageIndex} 页响应:list.length=${data.list?.length}, total=${data.total}`);

            if (pageIndex === 1) {
                apiTotal = data.total || 0;
                console.log(`API 返回总数:${apiTotal}`);
                console.log(`第 1 页数据量:${data.list?.length || 0}, 最新:${data.list?.[0]?.ctime}`);

                // 检查第 1 页是否是实时数据(最新数据在 2 天内)
                const now = new Date();
                const chinaNow = new Date(now.getTime() + 8 * 60 * 60 * 1000);
                const todayStr = chinaNow.toISOString().split('T')[0];
                const firstItemDate = data.list?.[0]?.ctime?.split(' ')[0];

                // 始终保持 page_size=3,确保数据实时性
                // 不切换到 page_size=10,避免数据滞后
                console.log(`第 1 页最新数据:${firstItemDate},继续使用 page_size=3 保证实时性`);
            }

            if (!data.list || data.list.length === 0) {
                console.log(`第 ${pageIndex} 页无数据,停止`);
                hasMore = false;
                break;
            }

            // 过滤数据
            let filtered = data.list;
            if (type === 'inherit') {
                const beforeCount = filtered.length;
                filtered = filtered.filter(item => item.action_type === 'inherit');
                console.log(`第 ${pageIndex} 页:捏同款过滤 ${beforeCount} → ${filtered.length} 条`);
            }

            allData.push(...filtered);
            console.log(`第 ${pageIndex} 页:获取 ${data.list.length} 条,过滤后 ${filtered.length} 条,累计 ${allData.length} 条`);

            // 不再提前停止!因为 API 返回的数据不是按时间排序的
            // 必须获取所有数据,然后在后面统一排序和过滤

            // 如果获取的数据少于 page_size,说明是最后一页
            // 注意:第 1 页用 page_size=3 探测,不参与停止检查
            if (pageIndex > 1 && data.list.length < pageSize) {
                console.log(`第 ${pageIndex} 页数据量 (${data.list.length}) < pageSize (${pageSize}),停止`);
                hasMore = false;
            } else if (pageIndex > 1) {
                console.log(`继续请求第 ${pageIndex + 1} 页...`);
            }

            pageIndex++;

            await new Promise(r => setTimeout(r, 100));
        }

        console.log(`循环结束:hasMore=${hasMore}, pageIndex=${pageIndex}, allData.length=${allData.length}`);
        console.log(`总共获取 ${allData.length} 条数据`);

        // 按时间倒序排序(确保最新数据在前面)
        allData.sort((a, b) => {
            return b.ctime.localeCompare(a.ctime);
        });

        // 调试:打印第一条和最后一条数据的时间
        if (allData.length > 0) {
            console.log(`最新数据时间:${allData[0].ctime}`);
            console.log(`最旧数据时间:${allData[allData.length - 1].ctime}`);
        }

        // 按时间范围过滤
        console.log(`[loadStatsData] 调用 filterByRange, days=${days}, allData.length=${allData.length}`);
        const filteredData = filterByRange(allData, days);
        console.log(`过滤后剩余 ${filteredData.length} 条数据`);
        console.log(`时间范围:最近${days === 'all' ? '全部' : days + '天'}, cutoffStr=${cutoffStr}`);

        // 调试:打印过滤后的日期分布
        if (filteredData.length > 0) {
            const dates = filteredData.map(d => d.ctime.split(' ')[0]);
            const uniqueDates = [...new Set(dates)].sort();
            console.log(`过滤后的日期分布:${uniqueDates.join(', ')}`);
        }

        // 如果过滤后为 0,显示警告
        if (allData.length > 0 && filteredData.length === 0) {
            console.warn(`⚠️ 所有数据都被过滤掉了!最新数据是${allData[0].ctime.split(' ')[0]},早于截止日期${cutoffStr}`);
        }

        // 粉丝/点赞/捏同款的总数从 userProfile 获取(更准确)
        let displayTotal = apiTotal;
        if (userProfile) {
            if (type === 'like') {
                displayTotal = parseInt(userProfile.total_likes) || apiTotal;
            } else if (type === 'inherit') {
                displayTotal = parseInt(userProfile.total_same_style) || apiTotal;
            } else if (type === 'fans') {
                displayTotal = userProfile.total_fans || apiTotal;
            }
        }

        return {
            total: filteredData.length,
            allTotal: displayTotal, // 显示准确的总数
            list: filteredData,
            byDate: groupByDate(filteredData)
        };
    } catch (error) {
        console.error('加载统计数据失败:', error);
        return null;
    }
}

// 渲染统计图表(Chart.js 折线图)
async function renderStatsChart(stats, type) {
    const ctx = document.getElementById('stats-chart');
    if (!ctx || !stats || !stats.byDate) return;

    // Chart.js 可能还在加载（主源被墙时自动切镜像），等它一会儿
    if (typeof Chart === 'undefined' && window.chartLibReady) {
        await window.chartLibReady;
    }
    if (typeof Chart === 'undefined') {
        const wrapper = document.getElementById('stats-chart-wrapper');
        if (wrapper) {
            const tip = document.createElement('p');
            tip.className = 'chart-unavailable';
            tip.textContent = '图表组件加载失败，统计数据仍可在上方卡片查看';
            const existing = wrapper.querySelector('.chart-unavailable');
            if (existing) existing.remove();
            wrapper.appendChild(tip);
        }
        return;
    }

    // 销毁旧图表
    if (statsChart) {
        statsChart.destroy();
    }

    const dates = Object.keys(stats.byDate).sort();
    const values = dates.map(d => stats.byDate[d]);

    // 颜色配置
    const colors = {
        fans: { border: '#667eea', bg: 'rgba(102, 126, 234, 0.1)' },
        like: { border: '#f5576c', bg: 'rgba(245, 87, 108, 0.1)' },
        inherit: { border: '#00f2fe', bg: 'rgba(0, 242, 254, 0.1)' }
    };

    const color = colors[type] || colors.fans;

    statsChart = new Chart(ctx, {
        type: 'line',
        data: {
            labels: dates.map(d => d.slice(5)), // "05-16"
            datasets: [{
                label: type === 'fans' ? '新增粉丝' : (type === 'like' ? '获赞数' : '捏同款数'),
                data: values,
                borderColor: color.border,
                backgroundColor: color.bg,
                borderWidth: 2,
                fill: true,
                tension: 0.3,
                pointRadius: 5,
                pointHoverRadius: 10,
                pointBackgroundColor: color.border,
                pointBorderColor: '#fff',
                pointBorderWidth: 2,
                pointHitRadius: 30 // 增大点击范围
            }]
        },
        options: {
            responsive: true,
            maintainAspectRatio: false,
            devicePixelRatio: window.devicePixelRatio || 1,
            plugins: {
                legend: {
                    display: false
                },
                tooltip: {
                    enabled: true,
                    mode: 'index',
                    intersect: false,
                    backgroundColor: 'rgba(0, 0, 0, 0.9)',
                    titleFont: { size: 14, weight: 'bold' },
                    bodyFont: { size: 13 },
                    padding: 12,
                    cornerRadius: 8,
                    displayColors: false,
                    callbacks: {
                        label: function(context) {
                            return `数量:${context.parsed.y}`;
                        },
                        title: function(items) {
                            const index = items[0].dataIndex;
                            const fullDate = dates[index];
                            return fullDate;
                        }
                    }
                }
            },
            scales: {
                y: {
                    beginAtZero: true,
                    ticks: {
                        precision: 0,
                        color: '#86868b',
                        font: { size: 12 }
                    },
                    grid: {
                        color: 'rgba(0, 0, 0, 0.05)'
                    }
                },
                x: {
                    ticks: {
                        color: '#86868b',
                        font: { size: 11 },
                        maxRotation: 0,
                        minRotation: 0,
                        autoSkip: true,
                        maxTicksLimit: 8
                    },
                    grid: {
                        display: false
                    }
                }
            },
            interaction: {
                mode: 'nearest',
                axis: 'x',
                intersect: false
            }
        }
    });
}

// 渲染统计摘要
function renderStatsSummary(stats, type) {
    const summaryEl = document.getElementById('stats-summary');
    if (!summaryEl || !stats) return;

    const typeLabel = type === 'fans' ? '粉丝' : (type === 'like' ? '点赞' : '捏同款');
    const classPrefix = type === 'fans' ? '' : (type === 'like' ? 'like' : 'inherit');

    // 计算日均
    const dateCount = Object.keys(stats.byDate).length || 1;
    const avgPerDay = (stats.total / dateCount).toFixed(1);

    // 获取最新数据时间
    const latestTime = stats.list?.[0]?.ctime || '无数据';

    summaryEl.innerHTML = `
        <div class="stat-card ${classPrefix}">
            <div class="stat-value">${stats.total}</div>
            <div class="stat-label">总计${typeLabel}</div>
        </div>
        <div class="stat-card ${classPrefix}">
            <div class="stat-value">${avgPerDay}</div>
            <div class="stat-label">日均${typeLabel}</div>
        </div>
        <div class="stat-card ${classPrefix}">
            <div class="stat-value">${stats.allTotal}</div>
            <div class="stat-label">历史总量</div>
        </div>
        <div class="stat-card stat-card--wide ${classPrefix}">
            <div class="stat-value" style="font-size: 14px; line-height: 1.4;">${latestTime}</div>
            <div class="stat-label">${typeLabel}最新</div>
        </div>
    `;
}

// 更新时间选项
function updateRangeOptions(type) {
    const select = document.getElementById('stats-range');
    if (!select) return;

    // 隐藏所有选项
    select.querySelectorAll('option').forEach(opt => {
        opt.style.display = 'none';
        opt.selected = false;
    });

    // 显示对应类型的选项,并选中第一个
    const showOptions = select.querySelectorAll(`option[data-for="${type}"]`);
    showOptions.forEach((opt, index) => {
        opt.style.display = 'block';
        if (index === 0) opt.selected = true; // 默认选第一个
    });
}

// 更新统计 UI
async function updateStatsUI() {
    const rangeSelect = document.getElementById('stats-range');
    const range = rangeSelect?.value || '7';
    const days = range === 'all' ? 'all' : parseInt(range);

    console.log(`[updateStatsUI] type=${currentStatsType}, range=${range}, days=${days}`);

    // 运行中：离开工具页时按钮上显示扳手动效
    statsBusy = true;
    syncNavBusy();

    // 展开图表面板（空闲时折叠）
    const chartWrapper = document.getElementById('stats-chart-wrapper');
    if (chartWrapper) chartWrapper.classList.remove('is-collapsed');

    // 显示加载提示
    const chartContainer = document.getElementById('stats-chart');
    if (chartContainer) {
        const typeName = currentStatsType === 'fans' ? '粉丝' : currentStatsType === 'like' ? '点赞' : '捏同款';
        const rangeName = range === 'all' ? '全部' :
                         range === '7' ? '最近 7 天' :
                         range === '14' ? '最近 14 天' :
                         range === '30' ? '最近 30 天' : `最近${range}天`;
        chartContainer.innerHTML = `<div class="stats-loading">${typeName} - ${rangeName} 加载中<div class="dots"><span>.</span><span>.</span><span>.</span><span>.</span></div></div>`;
    }

    const loadBtn = document.getElementById('load-stats');
    if (loadBtn) {
        loadBtn.disabled = true;
        loadBtn.textContent = '加载中...';
    }

    try {
        const stats = await loadStatsData(currentStatsType, days);

        if (stats) {
            console.log(`[updateStatsUI] 加载完成,total=${stats.total}, byDate 键数量=${Object.keys(stats.byDate).length}`);
            renderStatsSummary(stats, currentStatsType);
            renderStatsChart(stats, currentStatsType);
        } else if (chartWrapper) {
            chartWrapper.classList.add('is-collapsed');
        }
    } catch (err) {
        console.error('[updateStatsUI] 加载失败', err);
        if (chartWrapper) chartWrapper.classList.add('is-collapsed');
    } finally {
        statsBusy = false;
        syncNavBusy();

        if (loadBtn) {
            loadBtn.disabled = false;
            loadBtn.textContent = '加载数据';
        }
    }
}

// 一键回到顶部：滚过第一屏才出现
function setupBackToTop() {
    const btn = document.getElementById('back-to-top');
    if (!btn) return;

    const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
    let ticking = false;

    const update = () => {
        btn.classList.toggle('is-visible', window.scrollY > 320);
        ticking = false;
    };

    window.addEventListener('scroll', () => {
        if (ticking) return;
        ticking = true;
        window.requestAnimationFrame(update);
    }, { passive: true });

    update();

    btn.addEventListener('click', () => {
        window.scrollTo({ top: 0, behavior: reduceMotion.matches ? 'auto' : 'smooth' });
    });
}

function setupStats() {
    // 切换统计类型
    document.querySelectorAll('.stats-tab').forEach(tab => {
        tab.addEventListener('click', () => {
            document.querySelectorAll('.stats-tab').forEach(t => t.classList.remove('active'));
            tab.classList.add('active');
            currentStatsType = tab.dataset.type;
            updateRangeOptions(currentStatsType);
            // 只切换选项,不自动加载数据
            // 清空图表和摘要,提示用户点击加载
            if (statsChart) {
                statsChart.destroy();
                statsChart = null;
            }
            const summaryEl = document.getElementById('stats-summary');
            const chartEl = document.getElementById('stats-chart');
            const wrapperEl = document.getElementById('stats-chart-wrapper');
            if (summaryEl) summaryEl.innerHTML = '';
            if (chartEl) chartEl.innerHTML = '';
            // 没有数据时把面板折叠起来
            if (wrapperEl) wrapperEl.classList.add('is-collapsed');
        });
    });

    // 加载数据按钮
    const loadBtn = document.getElementById('load-stats');
    if (loadBtn) {
        loadBtn.addEventListener('click', () => updateStatsUI());
    }

    // 时间选项变化时,自动更新选中状态(确保只选中当前类型的一个选项)
    const rangeSelect = document.getElementById('stats-range');
    if (rangeSelect) {
        rangeSelect.addEventListener('change', () => {
            const type = currentStatsType;
            const selectedValue = rangeSelect.value;
            // 确保同类型的其他选项不被选中
            rangeSelect.querySelectorAll(`option[data-for="${type}"]`).forEach(opt => {
                opt.selected = (opt.value === selectedValue);
            });
        });
    }
}

// ============ 图库功能 ============

function setGalleryStatus(text) {
    const el = document.getElementById('gallery-search-status');
    if (el) el.textContent = text || '';
}

function setupGallery() {
    const loadBtn = document.getElementById('load-gallery');
    const loadMoreBtn = document.getElementById('load-more-gallery');
    const tabs = Array.from(document.querySelectorAll('[data-gallery-modality]'));
    const searchInput = document.getElementById('gallery-search');
    const searchBtn = document.getElementById('gallery-search-btn');
    const clearBtn = document.getElementById('gallery-search-clear');
    const gridEl = document.getElementById('gallery-grid');

    function resetGrid() {
        galleryPageIndex = 0;
        if (gridEl) gridEl.innerHTML = '';
        if (loadMoreBtn) loadMoreBtn.style.display = 'none';
        galleryHasMore = false;
        syncExportMarks('gallery');
    }

    function syncClearBtn() {
        if (clearBtn) clearBtn.style.display = galleryKeyword ? 'inline-flex' : 'none';
    }

    function startSearch() {
        const kw = searchInput ? searchInput.value.trim() : '';
        galleryKeyword = kw;
        syncClearBtn();
        resetGrid();
        loadGallery(true);
    }

    if (loadBtn) {
        loadBtn.addEventListener('click', () => {
            galleryKeyword = '';
            if (searchInput) searchInput.value = '';
            syncClearBtn();
            resetGrid();
            loadGallery(true);
        });
    }

    if (loadMoreBtn) {
        loadMoreBtn.addEventListener('click', () => loadGallery(false));
    }

    tabs.forEach(tab => {
        tab.addEventListener('click', () => {
            const modality = tab.getAttribute('data-gallery-modality');
            if (!modality || modality === galleryModality) return;
            galleryModality = modality;
            tabs.forEach(t => {
                const on = t === tab;
                t.classList.toggle('active', on);
                t.setAttribute('aria-selected', on ? 'true' : 'false');
            });
            // 视频作品没有保存提示词，搜索框对视频不可用
            if (searchInput) {
                const video = modality === 'VIDEO';
                searchInput.disabled = video;
                searchInput.placeholder = video
                    ? '视频作品没有保存提示词，暂不支持搜索'
                    : '搜索提示词里含这个词的作品，回车或点「搜索」';
            }
            resetGrid();
            setGalleryStatus('');
            loadGallery(true);
        });
    });

    if (searchBtn) searchBtn.addEventListener('click', startSearch);

    if (searchInput) {
        searchInput.addEventListener('keydown', (e) => {
            if (e.key === 'Enter') {
                e.preventDefault();
                startSearch();
            }
        });
        // 手动删空输入框 → 自动回到原样列表
        let clearTimer = null;
        searchInput.addEventListener('input', () => {
            if (searchInput.value.trim() || !galleryKeyword) return;
            clearTimeout(clearTimer);
            clearTimer = setTimeout(() => {
                if (searchInput.value.trim()) return;
                galleryKeyword = '';
                syncClearBtn();
                resetGrid();
                loadGallery(true);
            }, 340);
        });
    }

    if (clearBtn) {
        clearBtn.addEventListener('click', () => {
            if (searchInput) searchInput.value = '';
            galleryKeyword = '';
            syncClearBtn();
            resetGrid();
            loadGallery(true);
        });
    }
}

const PICTURE_EXTS = ['png', 'webp', 'gif', 'jpg', 'jpeg'];
// 审核没通过的作品通常只剩一份 webp 或 png，按这三类试就够
const PICTURE_PROBE_EXTS = ['webp', 'png', 'gif'];

function pictureUrlFor(uuid, ext) {
    return `https://oss.talesofai.cn/picture/${uuid}.${ext}`;
}

function pictureUrlExt(url) {
    const matched = String(url || '').match(/\.(png|webp|gif|jpe?g)(?:\?|$)/i);
    return matched ? matched[1].toLowerCase() : '';
}

// 每张图解析出真后缀后记一份，翻页或重绘时不再重复探测
const pictureExtCache = new Map();

function buildPictureCandidates(uuid, directUrl, status) {
    const list = [];
    const seen = new Set();
    const add = (url, ext) => {
        if (!url) return;
        const key = ext || pictureUrlExt(url) || url;
        if (seen.has(key)) return;
        seen.add(key);
        list.push(url);
    };
    const isSuccess = status === 'SUCCESS';
    const cached = pictureExtCache.get(uuid);
    if (cached) add(pictureUrlFor(uuid, cached), cached);
    if (directUrl) add(directUrl, pictureUrlExt(directUrl));
    // 生成失败(FAILURE)的作品在 OSS 上没有任何文件，不再空试四个后缀
    if (!isSuccess && status === 'FAILURE' && !directUrl) return list;
    const exts = isSuccess ? PICTURE_EXTS : PICTURE_PROBE_EXTS;
    exts.forEach(ext => add(pictureUrlFor(uuid, ext), ext));
    return list;
}

// 视频地址缓存：uuid -> { clean, watermark }（clean 是去掉水印的原片）
const videoUrlCache = new Map();

async function fetchVideoUrls(uuids, token) {
    const need = Array.from(new Set(uuids)).filter(u => u && !videoUrlCache.has(u));
    const chunkSize = 20;
    for (let i = 0; i < need.length; i += chunkSize) {
        const chunk = need.slice(i, i + chunkSize);
        try {
            const res = await fetch(API_BASE + '/v1/artifact/artifact-detail?uuids=' + chunk.join(',') + '&is_brief_only=false', {
                headers: { 'x-token': token, 'x-platform': 'nieta-app/web' }
            });
            if (!res.ok) continue;
            const data = await res.json();
            (Array.isArray(data) ? data : []).forEach(d => {
                const vurl = (d && d.detail && d.detail.video_url) || '';
                videoUrlCache.set(d.uuid, {
                    watermark: vurl,
                    clean: vurl ? vurl.replace(/_watermark(\.[a-z0-9]+)$/i, '$1') : ''
                });
            });
        } catch (error) {
            console.warn('读取视频地址失败:', error);
        }
    }
    return videoUrlCache;
}

async function hydrateVideoSources(gridEl) {
    const token = getToken();
    if (!token || !gridEl) return;
    const pending = Array.from(gridEl.querySelectorAll('.gallery-item[data-video="pending"]'));
    if (!pending.length) return;
    await fetchVideoUrls(pending.map(el => el.dataset.uuid), token);
    pending.forEach(el => {
        const info = videoUrlCache.get(el.dataset.uuid);
        const url = (info && (info.clean || info.watermark)) || '';
        const video = el.querySelector('video');
        const placeholder = video ? video.nextElementSibling : null;
        el.dataset.video = url ? 'ready' : 'none';
        if (url && video) {
            video.src = url;
            const urlEl = el.querySelector('.gallery-item-url');
            if (urlEl) {
                urlEl.textContent = url;
                urlEl.title = url;
            }
        } else if (video) {
            video.style.display = 'none';
            if (placeholder) placeholder.style.display = 'flex';
        }
    });
}

function buildGalleryItem(item, modality, preferDirectUrl = false) {
    const itemEl = document.createElement('div');
    itemEl.className = 'gallery-item';
    itemEl.dataset.uuid = item.uuid;
    galleryItemData.set(item.uuid, { item, modality });

    const directUrl = typeof item.url === 'string' ? item.url : '';
    const isSuccess = item.status === 'SUCCESS';
    const candidates = modality === 'PICTURE' ? buildPictureCandidates(item.uuid, directUrl, item.status) : [];

    let mediaHtml = '';
    let displayUrl = '';

    if (modality === 'VIDEO') {
        // 视频真地址只有 artifact-detail 的 detail.video_url 里有，先用缩略图当封面、src 异步补上
        displayUrl = directUrl || '';
        itemEl.dataset.video = isSuccess ? 'pending' : 'none';
        if (isSuccess) {
            // 悬停才播放，避免一进图库就下载 50 个视频
            itemEl.addEventListener('mouseenter', () => {
                const video = itemEl.querySelector('video');
                if (video && video.paused && video.src) video.play().catch(() => {});
            });
            itemEl.addEventListener('mouseleave', () => {
                const video = itemEl.querySelector('video');
                if (video && !video.paused) video.pause();
            });
        }
        mediaHtml = isSuccess
            ? `<video class="gallery-item-media" poster="${directUrl}" preload="none" muted loop playsinline onerror="this.style.display='none';if(this.nextElementSibling)this.nextElementSibling.style.display='flex'"></video><div class="gallery-item-media" style="display:none;align-items:center;justify-content:center;background:#000;color:#fff;font-size:2rem;">🎬</div>`
            : `<div class="gallery-item-media" style="display:flex;align-items:center;justify-content:center;background:#000;color:#fff;font-size:2rem;">🎬</div>`;
    } else {
        displayUrl = candidates[0] || '';
        mediaHtml = candidates.length
            ? `<img src="${displayUrl}" alt="" class="gallery-item-media" loading="lazy"/><div class="gallery-item-media" style="display:none;align-items:center;justify-content:center;color:#86868b;">❌</div>`
            : `<div class="gallery-item-media" style="display:flex;align-items:center;justify-content:center;color:#86868b;">❌</div>`;
    }

    itemEl.innerHTML = `
        ${mediaHtml}
        <div class="gallery-item-info">
            <div class="gallery-item-url">${displayUrl}</div>
            <div class="gallery-item-time">${item.ctime || item.mtime || ''}</div>
            <div class="item-meta-row">
                <span class="gallery-item-status ${isSuccess ? 'success' : 'failure'}">${isSuccess ? '成功' : '失败'}</span>
                <button class="item-detail-btn" onclick="showImageDetail('${item.uuid}', event)" title="查看详情">详情</button>
            </div>
        </div>
    `;

    // 图片后缀不固定：接口直链优先，失败再按 png→webp→gif→jpg→jpeg 依次退
    if (modality === 'PICTURE' && candidates.length) {
        const img = itemEl.querySelector('img');
        const urlEl = itemEl.querySelector('.gallery-item-url');
        const fallbackEl = itemEl.querySelector('.gallery-item-media + div');

        let idx = 0;

        const syncUrl = () => {
            if (!urlEl) return;
            urlEl.textContent = candidates[idx] || '';
            urlEl.title = candidates[idx] || '';
        };
        syncUrl();

        if (img) {
            img.addEventListener('load', function() {
                const ext = pictureUrlExt(candidates[idx]);
                if (ext) pictureExtCache.set(item.uuid, ext);
            });
            img.addEventListener('error', function() {
                if (idx < candidates.length - 1) {
                    idx++;
                    this.src = candidates[idx];
                    syncUrl();
                } else {
                    this.style.display = 'none';
                    if (fallbackEl) fallbackEl.style.display = 'flex';
                }
            });
        }
    }
    // 点击复制 URL(无论成功失败都可以复制),但详情按钮除外
    itemEl.addEventListener('click', async (e) => {
        // 导出模式：点卡片 = 选中/取消选中，不复制链接也不进详情
        if (exportState.gallery.active) {
            e.preventDefault();
            toggleExportCard('gallery', item.uuid, itemEl);
            return;
        }
        if (e.target.closest('.item-detail-btn')) {
            return;
        }

        try {
            const urlEl = itemEl.querySelector('.gallery-item-url');
            const urlToCopy = urlEl?.textContent || displayUrl;
            if (!urlToCopy) {
                showToast('这张图在服务器上已没有文件');
                return;
            }
            await navigator.clipboard.writeText(urlToCopy);
            showToast('已复制 URL,点击打开→', urlToCopy);
        } catch (e) {
            showToast('复制失败');
        }
    });

    return itemEl;
}

async function loadGallery(isFirstLoad = false) {
    if (galleryLoading) return;

    const token = getToken();
    if (!token) {
        alert('请先登录');
        return;
    }

    const modality = galleryModality;
    const keyword = galleryKeyword.trim();
    const searching = !!keyword && modality === 'PICTURE';
    const pageSize = 50;

    galleryLoading = true;
    const loadingEl = document.getElementById('gallery-loading');
    const loadMoreBtn = document.getElementById('load-more-gallery');
    const gridEl = document.getElementById('gallery-grid');

    if (loadingEl) loadingEl.style.display = 'block';
    if (loadMoreBtn) loadMoreBtn.style.display = 'none';

    try {
        let url = '';

        if (searching) {
            let userUuid = (userProfile && userProfile.uuid) || '';
            if (!userUuid) {
                const profile = await loadUserProfile();
                userUuid = (profile && profile.uuid) || '';
            }
            if (!userUuid) {
                showToast('获取用户信息失败，请重新登录');
                return;
            }
            url = `${API_BASE}/v1/picture/search?keywords=${encodeURIComponent(keyword)}&user_uuid=${encodeURIComponent(userUuid)}&page_index=${galleryPageIndex}&page_size=${pageSize}`;
        } else {
            url = `${API_BASE}/v1/artifact/list?page_index=${galleryPageIndex}&page_size=${pageSize}&modality=${modality}`;
        }

        const res = await fetch(url, {
            headers: {
                'x-token': token,
                'x-platform': 'nieta-app/web'
            }
        });

        if (!res.ok) {
            throw new Error('加载失败');
        }

        const data = await res.json();
        galleryTotal = data.total || 0;
        const list = data.list || [];
        galleryHasMore = list.length === pageSize;

        if (isFirstLoad && gridEl) {
            gridEl.innerHTML = '';
        }

        list.forEach(item => {
            if (gridEl) gridEl.appendChild(buildGalleryItem(item, modality, searching));
        });
        syncExportMarks('gallery');
        if (modality === 'VIDEO' && gridEl) hydrateVideoSources(gridEl);

        galleryPageIndex++;

        if (!gridEl) return;

        if (searching) {
            setGalleryStatus(`命中 ${galleryTotal} 个含「${keyword}」的图片 · 已显示 ${gridEl.children.length} 个`);
        } else {
            setGalleryStatus('');
        }

        if (list.length === 0 && gridEl.children.length === 0) {
            const empty = document.createElement('p');
            empty.className = 'gallery-empty';
            empty.textContent = searching ? `没有找到含「${keyword}」的图片` : '这里还什么都没有';
            gridEl.appendChild(empty);
        }

        // 显示加载更多按钮(如果返回的数据是满的)
        if (loadMoreBtn) {
            loadMoreBtn.style.display = list.length === pageSize ? 'block' : 'none';
        }

    } catch (error) {
        console.error('加载图库失败:', error);
        showToast('加载失败:' + error.message);
    } finally {
        galleryLoading = false;
        if (loadingEl) loadingEl.style.display = 'none';
    }
}

// ============ 我的造物 ============

let creationType = 'oc';
let creationPageIndex = 0;
let creationLoading = false;
let creationHasLoaded = false;
let creationHasMore = false;
const creationItems = new Map();
// 导出用的造物元数据：切 tab 会清空 creationItems，导出选区不能跟着丢
const creationExportMeta = new Map();
let currentCreationTag = '';
let currentCreationRaw = '';
let creationRawMode = false;

const CREATION_TYPE_LABEL = { oc: '角色', elementum: '元素' };
const CREATION_TYPE_ICON = { oc: '🧑‍🎨', elementum: '🧩' };

function setupCreations() {
    const loadBtn = document.getElementById('load-creations');
    const loadMoreBtn = document.getElementById('load-more-creations');
    const gridEl = document.getElementById('creations-grid');
    if (!loadBtn || !gridEl) return;

    const tabs = Array.from(document.querySelectorAll('[data-creation-type]'));

    loadBtn.addEventListener('click', () => {
        creationPageIndex = 0;
        creationItems.clear();
        gridEl.innerHTML = '';
        if (loadMoreBtn) loadMoreBtn.style.display = 'none';
        creationHasMore = false;
        loadCreations(true);
    });

    if (loadMoreBtn) {
        loadMoreBtn.addEventListener('click', () => loadCreations(false));
    }

    tabs.forEach(tab => {
        tab.addEventListener('click', () => {
            const type = tab.getAttribute('data-creation-type');
            if (!type || type === creationType) return;
            creationType = type;
            tabs.forEach(t => {
                const on = t === tab;
                t.classList.toggle('active', on);
                t.setAttribute('aria-selected', on ? 'true' : 'false');
            });
            creationPageIndex = 0;
            creationItems.clear();
            gridEl.innerHTML = '';
            if (loadMoreBtn) loadMoreBtn.style.display = 'none';
            creationHasMore = false;
            if (creationHasLoaded || getToken()) loadCreations(true);
        });
    });
}

async function loadCreations(isFirstLoad = false) {
    if (creationLoading) return;

    const token = getToken();
    if (!token) {
        alert('请先登录');
        return;
    }

    let userUuid = userProfile && userProfile.uuid;
    if (!userUuid) {
        const profile = await loadUserProfile();
        userUuid = profile && profile.uuid;
    }
    if (!userUuid) {
        showToast('获取用户信息失败，请重新登录');
        return;
    }

    creationLoading = true;
    creationHasLoaded = true;

    const loadingEl = document.getElementById('creations-loading');
    const loadMoreBtn = document.getElementById('load-more-creations');
    const gridEl = document.getElementById('creations-grid');
    if (loadingEl) loadingEl.style.display = 'block';
    if (loadMoreBtn) loadMoreBtn.style.display = 'none';

    const pageSize = 24;
    const type = creationType;

    try {
        const res = await fetch(`${API_BASE}/v2/travel/parent?user_uuid=${encodeURIComponent(userUuid)}&parent_type=${type}&page_index=${creationPageIndex}&page_size=${pageSize}`, {
            headers: {
                'x-token': token,
                'x-platform': 'nieta-app/web'
            }
        });

        if (!res.ok) {
            throw new Error(`加载失败（${res.status}）`);
        }

        const data = await res.json();
        const list = data.list || [];
        creationHasMore = list.length === pageSize;

        if (isFirstLoad) gridEl.innerHTML = '';

        list.forEach(item => gridEl.appendChild(buildCreationItem(item, type)));
        syncExportMarks('creations');

        if (isFirstLoad && list.length === 0) {
            const empty = document.createElement('p');
            empty.className = 'creation-empty';
            empty.textContent = `还没有${CREATION_TYPE_LABEL[type] || '造物'}，去捏一个吧`;
            gridEl.appendChild(empty);
        }

        creationPageIndex++;

        if (loadMoreBtn && list.length === pageSize) {
            loadMoreBtn.style.display = 'block';
        }
    } catch (error) {
        console.error('加载造物失败:', error);
        showToast('加载造物失败:' + error.message);
    } finally {
        creationLoading = false;
        if (loadingEl) loadingEl.style.display = 'none';
    }
}

function escapeAttr(str) {
    return String(str).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function buildCreationItem(item, type) {
    const uuid = item.uuid;
    const name = item.name || item.short_name || '未命名';
    const cover = (item.config && (item.config.avatar_img || item.config.header_img)) || '';
    creationItems.set(uuid, { name, type, cover, listItem: item });
    creationExportMeta.set(uuid, { uuid, name, type, cover, listItem: item });

    const el = document.createElement('div');
    el.className = 'gallery-item creation-item';
    el.dataset.uuid = uuid;

    const fallback = document.createElement('div');
    fallback.className = 'gallery-item-media creation-item-placeholder';
    fallback.textContent = CREATION_TYPE_ICON[type] || '✨';
    fallback.style.display = cover ? 'none' : 'flex';

    let img = null;
    if (cover) {
        img = document.createElement('img');
        img.className = 'gallery-item-media';
        img.loading = 'lazy';
        img.alt = name;
        img.src = cover;
        img.addEventListener('error', () => {
            img.style.display = 'none';
            fallback.style.display = 'flex';
        });
    }

    const info = document.createElement('div');
    info.className = 'gallery-item-info';
    const row = document.createElement('div');
    row.className = 'item-meta-row';

    const nameEl = document.createElement('span');
    nameEl.className = 'creation-name';
    nameEl.title = name;
    nameEl.textContent = name;

    const btn = document.createElement('button');
    btn.className = 'item-detail-btn';
    btn.type = 'button';
    btn.title = '查看原 tag';
    btn.textContent = '详情';
    btn.addEventListener('click', (e) => {
        e.stopPropagation();
        openCreationDetail(uuid);
    });

    row.appendChild(nameEl);
    row.appendChild(btn);
    info.appendChild(row);

    if (img) el.appendChild(img);
    el.appendChild(fallback);
    el.appendChild(info);

    el.addEventListener('click', () => {
        // 导出模式：点卡片 = 选中/取消选中
        if (exportState.creations.active) {
            toggleExportCard('creations', uuid, el);
            return;
        }
        openCreationDetail(uuid);
    });

    return el;
}

function stripCharacterWeights(text) {
    return String(text).split(/,\s*/).map(part => {
        const term = part.trim();
        if (!term) return '';
        const matched = term.match(/^\((.+):([0-9]*\.?[0-9]+)\)$/);
        // 不带权重的词是创建时按性别补上的 1girl / solo，不属于外观词条
        if (!matched) return '';
        const inner = matched[1].trim();
        const weight = parseFloat(matched[2]);
        if (!isFinite(weight)) return '';
        // 系统给每条外观词额外乘了 1.1，除掉它即可还原用户自己写的权重；2.0 是封顶值，原值只会更大
        const own = weight >= 2 ? 2 : Math.round((weight / 1.1) * 1000) / 1000;
        if (Math.abs(own - 1) < 0.005) return inner;
        return `(${inner}:${own})`;
    }).filter(Boolean).join(', ');
}

function renderCreationPrompts() {
    const labelEl = document.getElementById('creation-detail-label');
    const tagEl = document.getElementById('creation-detail-tag');
    if (labelEl) labelEl.textContent = creationRawMode ? '原始信息' : '原 tag';
    if (!tagEl) return;
    tagEl.classList.toggle('is-raw', creationRawMode);
    tagEl.textContent = creationRawMode ? currentCreationRaw : currentCreationTag;
}

function toggleCreationRaw() {
    if (!currentCreationRaw) return;
    creationRawMode = !creationRawMode;
    renderCreationPrompts();
}

async function openCreationDetail(uuid) {
    const modal = document.getElementById('creation-detail-modal');
    const nameEl = document.getElementById('creation-detail-name');
    const typeEl = document.getElementById('creation-detail-type');
    const tagEl = document.getElementById('creation-detail-tag');
    if (!modal || !tagEl) return;

    const meta = creationItems.get(uuid) || { name: '', type: creationType };

    currentCreationTag = '';
    currentCreationRaw = '';
    creationRawMode = false;
    renderCreationPrompts();
    if (nameEl) nameEl.textContent = meta.name || '-';
    if (typeEl) typeEl.textContent = CREATION_TYPE_LABEL[meta.type] || '-';
    tagEl.textContent = '加载中...';
    modal.classList.add('show');

    try {
        const token = getToken();
        if (!token) {
            tagEl.textContent = '请先登录';
            return;
        }

        const res = await fetch(`${API_BASE}/v2/oc/tcp-expand?tcp_uuid=${encodeURIComponent(uuid)}&weight=1`, {
            headers: {
                'x-token': token,
                'x-platform': 'nieta-app/web'
            }
        });

        if (!res.ok) throw new Error(`HTTP ${res.status}`);

        const data = await res.json();
        currentCreationRaw = JSON.stringify(data, null, 2);
        const isCharacter = (data.vtoken_type || '') === 'character';

        if (nameEl && data.name) nameEl.textContent = data.name;
        if (typeEl) typeEl.textContent = isCharacter ? '角色' : (data.vtoken_type ? '元素' : (CREATION_TYPE_LABEL[meta.type] || '-'));

        let raw = (data.positive_prompt == null ? '' : String(data.positive_prompt)).trim();
        // 接口偶尔把空词条写成字符串 "null" / "undefined"，当成没有词条处理
        if (/^(null|undefined|none)$/i.test(raw)) raw = '';

        currentCreationTag = raw ? (isCharacter ? stripCharacterWeights(raw) : raw) : (data.name || meta.name || '');
        renderCreationPrompts();
        if (!currentCreationTag) tagEl.textContent = '（无外观词条）';
    } catch (error) {
        console.error('获取造物详情失败:', error);
        currentCreationRaw = '';
        currentCreationTag = '';
        tagEl.textContent = `获取失败:${error.message}`;
    }
}

function closeCreationDetail() {
    const modal = document.getElementById('creation-detail-modal');
    if (modal) modal.classList.remove('show');
}

function copyCreationTag() {
    const text = creationRawMode ? currentCreationRaw : currentCreationTag;
    if (!text) {
        showToast(creationRawMode ? '暂无可复制的原始信息' : '暂无可复制的 tag');
        return;
    }
    navigator.clipboard.writeText(text).then(() => {
        showToast(creationRawMode ? '已复制原始信息' : '已复制原 tag');
    }).catch(() => {
        showToast('复制失败');
    });
}

document.addEventListener('click', (e) => {
    const modal = document.getElementById('creation-detail-modal');
    if (modal && e.target === modal) closeCreationDetail();
});

// ============ 批量导出 ============

// 纯前端打包：STORE 模式 ZIP（图片本身已压缩，再压没意义，还省掉 pako 依赖）
const EXPORT_KIND_LABEL = { creations: '造物', gallery: '作品' };

const exportState = {
    creations: { active: false, selected: new Set(), busy: false, loadingAll: false, cancel: false },
    gallery: { active: false, selected: new Set(), busy: false, loadingAll: false, cancel: false }
};

const ZIP_CRC_TABLE = (() => {
    const table = new Uint32Array(256);
    for (let i = 0; i < 256; i++) {
        let c = i;
        for (let k = 0; k < 8; k++) c = c & 1 ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
        table[i] = c >>> 0;
    }
    return table;
})();

function zipCrc32(bytes) {
    let c = 0xFFFFFFFF;
    for (let i = 0; i < bytes.length; i++) c = ZIP_CRC_TABLE[(c ^ bytes[i]) & 0xFF] ^ (c >>> 8);
    return (c ^ 0xFFFFFFFF) >>> 0;
}

function zipDosDateTime(date) {
    const year = Math.max(1980, date.getFullYear());
    return {
        time: ((date.getHours() & 0x1F) << 11) | ((date.getMinutes() & 0x3F) << 5) | ((date.getSeconds() >> 1) & 0x1F),
        date: (((year - 1980) & 0x7F) << 9) | (((date.getMonth() + 1) & 0x0F) << 5) | (date.getDate() & 0x1F)
    };
}

class ZipWriter {
    constructor(sink) {
        this.sink = sink;
        this.offset = 0;
        this.entries = [];
        this.encoder = new TextEncoder();
    }

    async write(chunk) {
        if (chunk && chunk.length) {
            await this.sink.write(chunk);
            this.offset += chunk.length;
        }
    }

    async addBytes(name, bytes, date = new Date()) {
        const nameBytes = this.encoder.encode(name);
        const data = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
        if (data.length > 0xFFFFFFF0) throw new Error('单个文件超过 4GB，无法打包');
        const crc = zipCrc32(data);
        const dos = zipDosDateTime(date);
        const header = new Uint8Array(30 + nameBytes.length);
        const view = new DataView(header.buffer);
        view.setUint32(0, 0x04034b50, true);
        view.setUint16(4, 20, true);
        view.setUint16(6, 0x0800, true); // UTF-8 文件名
        view.setUint16(8, 0, true);      // 0 = 只存储
        view.setUint16(10, dos.time, true);
        view.setUint16(12, dos.date, true);
        view.setUint32(14, crc, true);
        view.setUint32(18, data.length, true);
        view.setUint32(22, data.length, true);
        view.setUint16(26, nameBytes.length, true);
        view.setUint16(28, 0, true);
        header.set(nameBytes, 30);
        const offset = this.offset;
        await this.write(header);
        await this.write(data);
        this.entries.push({ nameBytes, crc, size: data.length, offset, time: dos.time, date: dos.date });
    }

    async addText(name, text, date = new Date()) {
        await this.addBytes(name, this.encoder.encode(String(text)), date);
    }

    async finish() {
        const start = this.offset;
        for (const entry of this.entries) {
            const record = new Uint8Array(46 + entry.nameBytes.length);
            const view = new DataView(record.buffer);
            view.setUint32(0, 0x02014b50, true);
            view.setUint16(4, 20, true);
            view.setUint16(6, 20, true);
            view.setUint16(8, 0x0800, true);
            view.setUint16(10, 0, true);
            view.setUint16(12, entry.time, true);
            view.setUint16(14, entry.date, true);
            view.setUint32(16, entry.crc, true);
            view.setUint32(20, entry.size, true);
            view.setUint32(24, entry.size, true);
            view.setUint16(28, entry.nameBytes.length, true);
            view.setUint32(42, entry.offset, true);
            record.set(entry.nameBytes, 46);
            await this.write(record);
        }
        const cdSize = this.offset - start;
        const eocd = new Uint8Array(22);
        const view = new DataView(eocd.buffer);
        view.setUint32(0, 0x06054b50, true);
        view.setUint16(8, this.entries.length, true);
        view.setUint16(10, this.entries.length, true);
        view.setUint32(12, cdSize, true);
        view.setUint32(16, start, true);
        await this.write(eocd);
    }
}

function createMemorySink() {
    const chunks = [];
    return {
        kind: 'memory',
        write: async (chunk) => { chunks.push(chunk); },
        finish: async () => new Blob(chunks, { type: 'application/zip' }),
        abort: async () => { chunks.length = 0; }
    };
}

// 优先直接写盘（大包不占内存），不支持时退回内存打包
async function createStreamSink(filename) {
    if (!window.__exportNoPicker && typeof window.showSaveFilePicker === 'function') {
        try {
            const handle = await window.showSaveFilePicker({
                suggestedName: filename,
                types: [{ description: 'ZIP 压缩包', accept: { 'application/zip': ['.zip'] } }]
            });
            const writable = await handle.createWritable();
            return {
                kind: 'file',
                write: async (chunk) => { await writable.write(chunk); },
                finish: async () => { await writable.close(); return null; },
                abort: async () => { try { await writable.abort(); } catch (err) { /* 已经关了 */ } }
            };
        } catch (error) {
            if (error && error.name === 'AbortError') throw error;
            console.warn('保存对话框不可用，改用内存打包:', error);
        }
    }
    return createMemorySink();
}

function downloadBlob(blob, filename) {
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 30000);
}

function exportTimestamp() {
    const d = new Date();
    const pad2 = (n) => String(n).padStart(2, '0');
    return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate());
}

const MIME_EXT = {
    'image/png': 'png',
    'image/jpeg': 'jpg',
    'image/jpg': 'jpg',
    'image/webp': 'webp',
    'image/gif': 'gif',
    'image/avif': 'avif',
    'video/mp4': 'mp4'
};

function extFromMime(type, fallback = 'bin') {
    const key = String(type || '').split(';')[0].trim().toLowerCase();
    return MIME_EXT[key] || fallback;
}

async function fetchBytes(url) {
    if (!url) return null;
    try {
        const res = await fetch(url, { mode: 'cors', cache: 'force-cache' });
        if (!res.ok) return null;
        const buffer = await res.arrayBuffer();
        if (!buffer || !buffer.byteLength) return null;
        return { bytes: new Uint8Array(buffer), contentType: res.headers.get('content-type') || '' };
    } catch (error) {
        return null;
    }
}

// 有界并发：同时最多跑 limit 个任务，结果按原顺序放进数组
async function mapConcurrent(items, limit, worker) {
    const total = items.length;
    const results = new Array(total);
    if (!total) return results;
    let next = 0;
    const runners = [];
    const lanes = Math.max(1, Math.min(limit, total));
    for (let lane = 0; lane < lanes; lane++) {
        runners.push((async () => {
            while (true) {
                const index = next++;
                if (index >= total) return;
                results[index] = await worker(items[index], index);
            }
        })());
    }
    await Promise.all(runners);
    return results;
}

// 注意：文件后面 5930 行还有一个同名 formatDuration(ms) 用于点赞记录，会覆盖本函数，故改名
function formatEta(seconds) {
    if (!isFinite(seconds)) return '未知';
    const sec = Math.max(1, Math.round(seconds));
    if (sec < 60) return sec + ' 秒';
    const min = Math.floor(sec / 60);
    const rest = sec % 60;
    return rest ? min + ' 分 ' + rest + ' 秒' : min + ' 分钟';
}

function formatSize(bytes) {
    const mb = bytes / 1048576;
    if (mb < 1) return Math.max(1, Math.round(bytes / 1024)) + ' KB';
    if (mb < 1024) return mb.toFixed(1) + ' MB';
    return (mb / 1024).toFixed(2) + ' GB';
}

function sanitizeZipName(name, fallback = '未命名') {
    let out = String(name == null ? '' : name)
        .replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_')
        .replace(/\s+/g, ' ')
        .trim();
    out = out.replace(/^\.+/, '').slice(0, 60).trim();
    return out || fallback;
}

function uniqueZipName(base, used) {
    let name = base;
    let i = 2;
    while (used.has(name)) {
        name = base + '-' + i;
        i++;
    }
    used.add(name);
    return name;
}

function exportDom(kind) {
    return {
        grid: document.getElementById(kind === 'creations' ? 'creations-grid' : 'gallery-grid'),
        bar: document.getElementById(kind + '-export-bar'),
        toggleBtn: document.getElementById(kind + '-export'),
        count: document.getElementById(kind + '-export-count'),
        status: document.getElementById(kind + '-export-status'),
        progress: document.getElementById(kind + '-export-progress'),
        fill: document.getElementById(kind + '-export-fill'),
        runBtn: document.getElementById(kind + '-export-run'),
        cancelBtn: document.getElementById(kind + '-export-cancel'),
        selectAllBtn: document.getElementById(kind + '-select-all'),
        selectNoneBtn: document.getElementById(kind + '-select-none')
    };
}

function setExportStatus(kind, text) {
    const dom = exportDom(kind);
    if (dom.status) dom.status.textContent = text || '';
}

function setExportProgress(kind, done, total) {
    const dom = exportDom(kind);
    if (!dom.progress) return;
    if (!total) {
        dom.progress.hidden = true;
        if (dom.fill) dom.fill.style.width = '0%';
        return;
    }
    dom.progress.hidden = false;
    if (dom.fill) dom.fill.style.width = Math.round((done / total) * 100) + '%';
}

function syncExportBar(kind) {
    const st = exportState[kind];
    const dom = exportDom(kind);
    const count = st.selected.size;
    if (dom.count) dom.count.textContent = '已选 ' + count + ' 个';
    if (dom.runBtn) {
        dom.runBtn.disabled = st.busy || count === 0;
        dom.runBtn.textContent = st.busy ? '导出中…' : (count > 1 ? '导出所选 ' + count + ' 个' : '导出所选');
    }
    if (dom.cancelBtn) dom.cancelBtn.textContent = st.busy ? '取消导出' : '退出';
    if (dom.selectAllBtn) dom.selectAllBtn.disabled = st.busy || st.loadingAll;
    if (dom.selectNoneBtn) dom.selectNoneBtn.disabled = st.busy || st.loadingAll;
    if (dom.toggleBtn) dom.toggleBtn.disabled = st.busy;
    if (dom.toggleBtn) dom.toggleBtn.classList.toggle('is-active', st.active);
}

function clearExportMarks(kind) {
    const dom = exportDom(kind);
    if (!dom.grid) return;
    dom.grid.querySelectorAll('.gallery-item.is-selected').forEach(el => el.classList.remove('is-selected'));
}

// 列表重绘后把选区的勾重新贴回卡片（选区以 uuid 为准，不依赖 DOM）
function syncExportMarks(kind) {
    const st = exportState[kind];
    const dom = exportDom(kind);
    if (!st || !dom.grid) return;
    dom.grid.querySelectorAll('.gallery-item').forEach(el => {
        el.classList.toggle('is-selected', !!(el.dataset.uuid && st.selected.has(el.dataset.uuid)));
    });
}

function resetExportSelection(kind) {
    const st = exportState[kind];
    if (!st) return;
    st.selected.clear();
    clearExportMarks(kind);
    setExportProgress(kind, 0, 0);
    setExportStatus(kind, '');
    syncExportBar(kind);
}

function enterExportMode(kind) {
    const st = exportState[kind];
    const dom = exportDom(kind);
    st.active = true;
    st.cancel = false;
    st.selected.clear();
    if (dom.grid) dom.grid.classList.add('is-exporting');
    if (dom.bar) dom.bar.hidden = false;
    clearExportMarks(kind);
    setExportProgress(kind, 0, 0);
    setExportStatus(kind, '');
    syncExportBar(kind);
}

function exitExportMode(kind) {
    const st = exportState[kind];
    const dom = exportDom(kind);
    st.active = false;
    st.cancel = false;
    st.selected.clear();
    if (dom.grid) dom.grid.classList.remove('is-exporting');
    if (dom.bar) dom.bar.hidden = true;
    clearExportMarks(kind);
    setExportProgress(kind, 0, 0);
    setExportStatus(kind, '');
    syncExportBar(kind);
}

function toggleExportCard(kind, uuid, el) {
    const st = exportState[kind];
    if (!st.active || st.busy) return;
    if (st.selected.has(uuid)) {
        st.selected.delete(uuid);
        if (el) el.classList.remove('is-selected');
    } else {
        st.selected.add(uuid);
        if (el) el.classList.add('is-selected');
    }
    syncExportBar(kind);
}

// 全选不逐个渲染卡片（图库上千张，全部插进 DOM 会把内存和网络打爆），
// 只翻页把 uuid / url / 状态这些导出要用的字段收进内存
async function fetchAllCreationsForExport(token, types) {
    let userUuid = userProfile && userProfile.uuid;
    if (!userUuid) {
        const profile = await loadUserProfile();
        userUuid = profile && profile.uuid;
    }
    if (!userUuid) throw new Error('获取用户信息失败，请重新登录');

    const pageSize = 100;
    const out = [];
    for (const type of types) {
        let page = 0;
        let guard = 0;
        while (guard < 200) {
            if (exportState.creations.cancel) return out;
            const res = await fetch(API_BASE + '/v2/travel/parent?user_uuid=' + encodeURIComponent(userUuid) + '&parent_type=' + type + '&page_index=' + page + '&page_size=' + pageSize, {
                headers: { 'x-token': token, 'x-platform': 'nieta-app/web' }
            });
            if (!res.ok) throw new Error('加载失败（' + res.status + '）');
            const data = await res.json();
            const list = data.list || [];
            list.forEach(item => out.push({ item, type }));
            setExportStatus('creations', '正在读取列表 ' + out.length + ' 个…');
            if (list.length < pageSize) break;
            page++;
            guard++;
        }
    }
    return out;
}

async function fetchAllGalleryForExport(token) {
    const modality = galleryModality;
    const keyword = galleryKeyword.trim();
    const searching = !!keyword && modality === 'PICTURE';
    let userUuid = '';
    if (searching) {
        userUuid = (userProfile && userProfile.uuid) || '';
        if (!userUuid) {
            const profile = await loadUserProfile();
            userUuid = (profile && profile.uuid) || '';
        }
        if (!userUuid) throw new Error('获取用户信息失败，请重新登录');
    }

    const pageSize = 50;
    const out = [];
    let page = 0;
    let guard = 0;
    while (guard < 600) {
        if (exportState.gallery.cancel) break;
        const url = searching
            ? API_BASE + '/v1/picture/search?keywords=' + encodeURIComponent(keyword) + '&user_uuid=' + encodeURIComponent(userUuid) + '&page_index=' + page + '&page_size=' + pageSize
            : API_BASE + '/v1/artifact/list?page_index=' + page + '&page_size=' + pageSize + '&modality=' + modality;
        const res = await fetch(url, {
            headers: { 'x-token': token, 'x-platform': 'nieta-app/web' }
        });
        if (!res.ok) throw new Error('加载失败（' + res.status + '）');
        const data = await res.json();
        const list = data.list || [];
        list.forEach(item => out.push(item));
        setExportStatus('gallery', '正在读取列表 ' + out.length + ' 个…');
        if (list.length < pageSize) break;
        page++;
        guard++;
    }
    return { list: out, modality };
}

async function exportSelectAll(kind) {
    const st = exportState[kind];
    const dom = exportDom(kind);
    if (!st.active || st.busy || st.loadingAll) return;

    const token = getToken();
    if (!token) {
        showToast('请先登录');
        return;
    }

    st.loadingAll = true;
    st.cancel = false;
    syncExportBar(kind);
    setExportStatus(kind, '正在遍历全部，请稍等…');

    try {
        if (kind === 'creations') {
            // 角色 + 元素都算造物，一次全选到底
            const list = await fetchAllCreationsForExport(token, ['oc', 'elementum']);
            list.forEach(({ item, type }) => {
                const meta = {
                    uuid: item.uuid,
                    name: item.name || item.short_name || '未命名',
                    type,
                    cover: (item.config && (item.config.avatar_img || item.config.header_img)) || '',
                    listItem: item
                };
                creationItems.set(item.uuid, meta);
                creationExportMeta.set(item.uuid, meta);
                st.selected.add(item.uuid);
            });
        } else {
            const { list, modality } = await fetchAllGalleryForExport(token);
            list.forEach(item => {
                if (!item || !item.uuid) return;
                galleryItemData.set(item.uuid, { item, modality });
                st.selected.add(item.uuid);
            });
        }

        // 已经渲染出来的卡片同步打上勾
        if (dom.grid) {
            dom.grid.querySelectorAll('.gallery-item').forEach(el => {
                if (el.dataset.uuid && st.selected.has(el.dataset.uuid)) el.classList.add('is-selected');
            });
        }
        setExportStatus(kind, '已全选 ' + st.selected.size + ' 个');
    } catch (error) {
        console.error('全选失败:', error);
        setExportStatus(kind, '遍历失败：' + (error && error.message ? error.message : error));
    } finally {
        st.loadingAll = false;
        syncExportBar(kind);
    }
}

function exportSelectNone(kind) {
    resetExportSelection(kind);
}

// 词条格式化（图片详情弹窗和导出共用一套规则）
function formatRawPromptText(rawPrompt, joiner = ', ') {
    const list = Array.isArray(rawPrompt) ? rawPrompt : [];
    return list.map(p => {
        const weight = p.weight;
        if (p.type === 'oc_vtoken_adaptor') {
            const text = '@' + (p.name || '');
            if (weight !== undefined && weight !== 1) return text + ':' + parseFloat(weight.toFixed(1));
            return text;
        }
        if (p.type === 'elementum') {
            const text = '/' + (p.name || '');
            if (weight !== undefined && weight !== 1) return text + ':' + parseFloat(weight.toFixed(1));
            return text;
        }
        if (p.type === 'freetext') {
            const text = p.value || '';
            if (!text) return null;
            if (weight !== undefined && weight !== 1) return '(' + text + ':' + parseFloat(weight.toFixed(1)) + ')';
            return text;
        }
        return null;
    }).filter(Boolean).join(joiner);
}

const BIO_FIELD_LABEL = [
    ['age', '年龄'],
    ['name', '名称'],
    ['persona', '人设'],
    ['interests', '兴趣'],
    ['occupation', '职业'],
    ['description', '描述']
];

function buildBioText(bio) {
    if (!bio) return '';
    if (typeof bio === 'string') return bio.trim();
    const lines = [];
    BIO_FIELD_LABEL.forEach(([key, label]) => {
        const value = bio[key];
        if (value == null) return;
        const text = String(value).trim();
        if (!text) return;
        lines.push(label + '：' + text);
    });
    return lines.join('\n');
}

const ELEMENTUM_PARAM_FIELDS = [
    ['model_series', '模型'],
    ['ckpt', '底模'],
    ['vae', 'VAE'],
    ['steps', '步数'],
    ['sampler_name', '采样器'],
    ['scheduler', '调度器'],
    ['cfg', 'CFG'],
    ['hr_scale', '高清修复倍率'],
    ['hires_steps', '高清修复步数'],
    ['hires_strength', '重绘幅度'],
    ['workflow_name', '工作流'],
    ['preset_key', '预设']
];

function buildElementumParamText(detail) {
    const lines = [];
    ELEMENTUM_PARAM_FIELDS.forEach(([key, label]) => {
        const value = detail[key];
        if (value == null || value === '') return;
        lines.push(label + '：' + value);
    });
    return lines.join('\n');
}

function normalizeRawPrompt(value) {
    let raw = value == null ? '' : String(value).trim();
    // 接口偶尔把空词条写成字符串 "null" / "undefined"
    if (/^(null|undefined|none)$/i.test(raw)) raw = '';
    return raw;
}

function buildCreationInfoText(meta, detail, listItem) {
    const d = detail || {};
    const isCharacter = (d.vtoken_type || '') === 'character';
    const raw = normalizeRawPrompt(d.positive_prompt);
    const clean = raw && isCharacter ? stripCharacterWeights(raw) : raw;
    const lines = [];

    lines.push('名称：' + (d.name || meta.name || ''));
    lines.push('类型：' + (isCharacter ? '角色' : '元素'));
    lines.push('UUID：' + meta.uuid);
    if (listItem) {
        if (listItem.ctime) lines.push('创建时间：' + listItem.ctime);
        if (listItem.mtime) lines.push('更新时间：' + listItem.mtime);
        if (listItem.status) lines.push('状态：' + listItem.status);
        if (listItem.accessibility) lines.push('可见性：' + listItem.accessibility);
    }

    lines.push('');
    lines.push('原始 tag：');
    lines.push(raw || '（无）');

    if (isCharacter && clean && clean !== raw) {
        lines.push('');
        lines.push('去掉系统权重后的 tag：');
        lines.push(clean);
    }

    if (!isCharacter) {
        const params = buildElementumParamText(d);
        if (params) {
            lines.push('');
            lines.push('生成参数：');
            lines.push(params);
        }
    }

    const bioText = buildBioText(d.bio);
    if (bioText) {
        lines.push('');
        lines.push('简介：');
        lines.push(bioText);
    }

    if (d.ref_image_url) {
        lines.push('');
        lines.push('参考图：' + d.ref_image_url);
    }

    return lines.join('\n') + '\n';
}

function exportFileName(kind) {
    return (kind === 'creations' ? '捏ta造物-' : '捏ta图库-') + exportTimestamp() + '.zip';
}

async function runExport(kind) {
    const st = exportState[kind];
    if (!st.active || st.busy) return;
    if (st.selected.size === 0) {
        showToast('先选几个再导出吧');
        return;
    }

    const token = getToken();
    if (!token) {
        alert('请先登录');
        return;
    }

    if (st.selected.size > 15) {
        const ok = confirm('将导出 ' + st.selected.size + ' 个' + EXPORT_KIND_LABEL[kind] + '，压缩包可能比较大（几百 MB 甚至几个 GB），继续吗？');
        if (!ok) return;
    }

    const filename = exportFileName(kind);
    let sink;
    try {
        sink = await createStreamSink(filename);
    } catch (error) {
        // 用户在保存对话框里点了取消
        return;
    }

    st.busy = true;
    st.cancel = false;
    syncExportBar(kind);
    setExportProgress(kind, 0, st.selected.size);

    let result = null;
    try {
        result = kind === 'creations' ? await exportCreationsZip(st, sink, token) : await exportGalleryZip(st, sink, token);
    } catch (error) {
        console.error('导出失败:', error);
        try { await sink.abort(); } catch (err) { /* ignore */ }
        setExportStatus(kind, '导出失败：' + (error && error.message ? error.message : error));
        showToast('导出失败：' + (error && error.message ? error.message : error));
    } finally {
        st.busy = false;
        syncExportBar(kind);
    }

    if (!result) return;

    if (result.cancelled) {
        setExportStatus(kind, '已取消导出');
        setExportProgress(kind, 0, 0);
        showToast('已取消导出');
        return;
    }

    setExportProgress(kind, st.selected.size, st.selected.size);
    const failNote = result.failed ? '，' + result.failed + ' 个没能打包' : '';
    setExportStatus(kind, '已导出 ' + result.done + ' 个' + failNote);
    showToast('已导出 ' + result.done + ' 个' + EXPORT_KIND_LABEL[kind] + failNote);
}

async function exportCreationsZip(st, sink, token) {
    const zip = new ZipWriter(sink);
    const uuids = Array.from(st.selected);
    const total = uuids.length;
    const usedFolders = new Set();
    let done = 0;
    let failed = 0;
    const failedNames = [];

    for (let i = 0; i < uuids.length; i++) {
        if (st.cancel) break;
        const uuid = uuids[i];
        const meta = Object.assign({ uuid }, creationExportMeta.get(uuid) || creationItems.get(uuid) || { name: '未命名', type: creationType, cover: '' });
        setExportStatus('creations', '正在打包 ' + (i + 1) + '/' + total + '：' + (meta.name || uuid.slice(0, 8)));
        setExportProgress('creations', i, total);

        let detail = null;
        try {
            const res = await fetch(API_BASE + '/v2/oc/tcp-expand?tcp_uuid=' + encodeURIComponent(uuid) + '&weight=1', {
                headers: { 'x-token': token, 'x-platform': 'nieta-app/web' }
            });
            if (res.ok) detail = await res.json();
        } catch (error) {
            console.warn('获取造物详情失败:', uuid, error);
        }

        const displayName = (detail && detail.name) || meta.name || '未命名';
        // 文件夹带角色/元素前缀，一眼区分两类造物
        const typeLabel = CREATION_TYPE_LABEL[meta.type] || '造物';
        const folder = uniqueZipName(sanitizeZipName(typeLabel + '-' + displayName), usedFolders);

        try {
            const coverCandidates = [];
            if (meta.cover) coverCandidates.push(meta.cover);
            if (detail && detail.image_url) coverCandidates.push(detail.image_url);
            for (const url of coverCandidates) {
                const got = await fetchBytes(url);
                if (!got) continue;
                const ext = extFromMime(got.contentType, pictureUrlExt(url) || 'png');
                await zip.addBytes(folder + '/封面.' + ext, got.bytes);
                break;
            }

            await zip.addText(folder + '/信息.txt', buildCreationInfoText(meta, detail, meta.listItem));
            if (detail) {
                await zip.addText(folder + '/原始信息.json', JSON.stringify(detail, null, 2));
            }
            done++;
        } catch (error) {
            console.error('打包造物失败:', uuid, error);
            failed++;
            failedNames.push(typeLabel + '-' + displayName);
        }
    }

    if (st.cancel) {
        try { await sink.abort(); } catch (error) { /* ignore */ }
        return { cancelled: true, done, failed };
    }

    if (failedNames.length) {
        await zip.addText('打包失败的造物.txt', failedNames.join('\n') + '\n');
    }

    await zip.finish();
    const blob = await sink.finish();
    if (blob) downloadBlob(blob, exportFileName('creations'));
    return { cancelled: false, done, failed };
}

function promptLineText(text) {
    return String(text == null ? '' : text).replace(/[\t\r\n]+/g, ' ').trim();
}

// 词条（提示词）批量取回，6 条并发，比逐批串行快 5 倍以上
async function fetchGalleryPromptsForExport(uuids, token, report) {
    const promptMap = new Map();
    const chunkSize = 20;
    const chunks = [];
    for (let i = 0; i < uuids.length; i += chunkSize) chunks.push(uuids.slice(i, i + chunkSize));
    await mapConcurrent(chunks, 6, async (chunk) => {
        try {
            const res = await fetch(API_BASE + '/v1/artifact/artifact-detail?uuids=' + chunk.join(',') + '&is_brief_only=false', {
                headers: { 'x-token': token, 'x-platform': 'nieta-app/web' }
            });
            if (res.ok) {
                const data = await res.json();
                (Array.isArray(data) ? data : []).forEach(detail => {
                    promptMap.set(detail.uuid, formatRawPromptText((detail.input || {}).rawPrompt, ', '));
                });
            }
        } catch (error) {
            console.warn('批量读取词条失败:', error);
        }
        if (report) report.done++;
    });
    return promptMap;
}

// 取一张图/一个视频的真实字节（按候选地址依次尝试），返回 { bytes, ext }
async function downloadGalleryItem(meta) {
    const item = meta.item || {};
    let candidates;
    if (meta.modality === 'VIDEO') {
        const info = videoUrlCache.get(meta.uuid) || {};
        candidates = [info.clean, info.watermark].filter(Boolean);
    } else {
        candidates = buildPictureCandidates(meta.uuid, typeof item.url === 'string' ? item.url : '', item.status);
    }
    // 并发抓取偶尔会碰到一次网络抖动，失败后再试一轮（真的没文件的图重试也很快）
    for (let attempt = 0; attempt < 2; attempt++) {
        if (attempt) await new Promise(resolve => setTimeout(resolve, 350));
        for (const url of candidates) {
            const got = await fetchBytes(url);
            if (!got) continue;
            return {
                bytes: got.bytes,
                ext: extFromMime(got.contentType, pictureUrlExt(url) || (meta.modality === 'VIDEO' ? 'mp4' : 'png'))
            };
        }
    }
    return null;
}

async function exportGalleryZip(st, sink, token) {
    const zip = new ZipWriter(sink);
    const uuids = Array.from(st.selected);
    const total = uuids.length;
    const metas = uuids.map(uuid => {
        const entry = galleryItemData.get(uuid);
        return {
            uuid,
            item: (entry && entry.item) || {},
            modality: (entry && entry.modality) || galleryModality
        };
    });

    const modalities = new Set(metas.map(m => m.modality));
    const modality = modalities.size === 1 ? Array.from(modalities)[0] : 'MIXED';
    const rootFolder = modality === 'PICTURE' ? '图片' : (modality === 'VIDEO' ? '视频' : '素材');
    const modalityLabel = modality === 'PICTURE' ? '图片' : (modality === 'VIDEO' ? '视频' : '图片 + 视频');

    // 词条与图片并行取：词条批次多、每次十几毫秒的往返，串行下来要白等一两分钟
    const pictureUuids = metas.filter(m => m.modality === 'PICTURE').map(m => m.uuid);
    const promptReport = { done: 0, total: Math.ceil(pictureUuids.length / 20) };
    const promptTask = pictureUuids.length
        ? fetchGalleryPromptsForExport(pictureUuids, token, promptReport)
        : Promise.resolve(new Map());

    const videoUuids = metas.filter(m => m.modality === 'VIDEO').map(m => m.uuid);
    if (videoUuids.length) {
        setExportStatus('gallery', '正在读取 ' + videoUuids.length + ' 个视频的下载地址…');
        await fetchVideoUrls(videoUuids, token);
    }

    if (st.cancel) {
        try { await sink.abort(); } catch (error) { /* ignore */ }
        return { cancelled: true, done: 0, failed: 0 };
    }

    const padWidth = Math.max(3, String(total).length);
    const rows = [];
    let done = 0;
    let failed = 0;
    const startedAt = Date.now();
    let fetchedBytes = 0;

    // 边下边写：同时抓 6 个（视频单个就近 100MB，串行更稳），落盘顺序仍与选区一致
    const maxInflight = modality === 'VIDEO' ? 1 : 6;
    const pending = new Map();
    let nextIndex = 0;
    const fillWindow = () => {
        while (nextIndex < metas.length && pending.size < maxInflight * 2) {
            const index = nextIndex++;
            pending.set(index, downloadGalleryItem(metas[index]));
        }
    };
    fillWindow();

    for (let i = 0; i < metas.length; i++) {
        if (st.cancel) break;
        const meta = metas[i];
        const job = pending.get(i);
        pending.delete(i);
        const number = String(i + 1).padStart(padWidth, '0');
        const created = String(meta.item.ctime || meta.item.mtime || '').trim();

        let saved = null;
        try {
            const got = await job;
            if (got) {
                fetchedBytes += got.bytes.length;
                const name = number + '.' + got.ext;
                await zip.addBytes(rootFolder + '/' + name, got.bytes);
                saved = name;
            }
        } catch (error) {
            console.warn('下载失败:', meta.uuid, error);
        }
        fillWindow();

        if (saved) {
            done++;
            rows.push([number, saved, meta.uuid, created]);
        } else {
            failed++;
            rows.push([number, '（下载失败）', meta.uuid, created]);
        }

        if ((i + 1) % 3 === 0 || i === metas.length - 1) {
            const elapsed = Math.max(0.001, (Date.now() - startedAt) / 1000);
            const rate = (i + 1) / elapsed;
            let text = '正在下载 ' + (i + 1) + '/' + total + ' · ' + rate.toFixed(1) + ' 个/秒 · 已取 ' + formatSize(fetchedBytes);
            if (i + 1 < total) text += ' · 剩余 ' + formatEta((total - i - 1) / rate);
            if (promptReport.total && promptReport.done < promptReport.total) {
                text += ' · 词条 ' + promptReport.done + '/' + promptReport.total;
            }
            setExportStatus('gallery', text);
            setExportProgress('gallery', i + 1, total);
        }
    }

    if (st.cancel) {
        try { await sink.abort(); } catch (error) { /* ignore */ }
        return { cancelled: true, done, failed };
    }

    const promptMap = await promptTask;

    const lines = [];
    lines.push('捏ta 图库导出');
    lines.push('导出时间：' + new Date().toLocaleString('zh-CN'));
    lines.push('类型：' + modalityLabel);
    lines.push('数量：' + done + ' 个' + (failed ? '（另有 ' + failed + ' 个下载失败）' : ''));
    lines.push((modality === 'PICTURE' ? '图片' : '文件') + '按选中顺序重新编号，编号与下面表格一一对应。');
    lines.push('');
    lines.push('编号\t文件名\tUUID\t创建时间\t提示词');
    rows.forEach(row => lines.push(
        row[0] + '\t' + row[1] + '\t' + row[2] + '\t' + (row[3] || '—') + '\t' +
        promptLineText(promptMap.get(row[2]) || '（没有保存提示词）')
    ));

    await zip.addText('提示词.txt', lines.join('\n') + '\n');

    await zip.finish();
    const blob = await sink.finish();
    if (blob) downloadBlob(blob, exportFileName('gallery'));
    return { cancelled: false, done, failed };
}

function setupExport() {
    ['creations', 'gallery'].forEach(kind => {
        const dom = exportDom(kind);
        if (dom.toggleBtn) {
            dom.toggleBtn.addEventListener('click', () => {
                if (exportState[kind].active) {
                    exitExportMode(kind);
                } else {
                    enterExportMode(kind);
                }
            });
        }
        if (dom.runBtn) dom.runBtn.addEventListener('click', () => runExport(kind));
        if (dom.cancelBtn) {
            dom.cancelBtn.addEventListener('click', () => {
                const st = exportState[kind];
                if (st.busy) {
                    st.cancel = true;
                    setExportStatus(kind, '正在取消…');
                    return;
                }
                exitExportMode(kind);
            });
        }
        if (dom.selectAllBtn) dom.selectAllBtn.addEventListener('click', () => exportSelectAll(kind));
        if (dom.selectNoneBtn) dom.selectNoneBtn.addEventListener('click', () => exportSelectNone(kind));
        syncExportBar(kind);
    });
}

// ============ 兑换码仓库 ============

const COUPON_STORE_KEY = 'neta_coupon_vault_v1';
const COUPON_PAGE_SIZE = 100;
const COUPON_SCAN_GAP = 50;
const COUPON_REDEEM_GAP = 260;
const COUPON_MAX_AGE_MS = 400 * 24 * 60 * 60 * 1000;
const COUPON_DAREN_WEEKLY_CANDY = 50;
const COUPON_DAREN_TTL_MS = 14 * 24 * 60 * 60 * 1000;
const COUPON_TEXT_LIMIT = 4000;
const COUPON_SECTIONS = [
    { id: 'SEC_PUBLIC', label: '官方广播' },
    { id: 'SEC_INTERACTS', label: '互动通知' },
    { id: 'SEC_SUBSCRIBE', label: '订阅更新' }
];
const COUPON_STATUS_TEXT = {
    pending: '待兑换',
    redeemed: '已使用',
    used: '已使用',
    expired: '已过期',
    invalid: '无效',
    failed: '兑换失败'
};
const COUPON_STATUS_CLASS = {
    pending: '',
    redeemed: 'coupon-state--ok',
    used: 'coupon-state--muted',
    expired: 'coupon-state--warn',
    invalid: 'coupon-state--muted',
    failed: 'coupon-state--err'
};

let couponVault = null;
let couponScanning = false;
let couponRedeeming = false;
let couponConfirmOpen = false;
let couponConfirmTargets = [];
let couponClearArmed = false;
let couponClearTimer = null;

function couponSleep(ms) {
    return new Promise(function (resolve) {
        setTimeout(resolve, ms);
    });
}

function couponLoadVault() {
    try {
        const raw = localStorage.getItem(COUPON_STORE_KEY);
        const data = raw ? JSON.parse(raw) : null;
        if (data && data.accounts && typeof data.accounts === 'object') {
            return data;
        }
    } catch (error) {
        console.warn('读取兑换码缓存失败', error);
    }
    return { v: 1, accounts: {} };
}

function couponSaveVault() {
    try {
        localStorage.setItem(COUPON_STORE_KEY, JSON.stringify(couponVault));
    } catch (error) {
        console.warn('保存兑换码缓存失败', error);
    }
}

function couponTokenUuid() {
    const token = getToken();
    if (!token) {
        return '';
    }
    try {
        const part = token.split('.')[1];
        if (!part) {
            return '';
        }
        const json = atob(part.replace(/-/g, '+').replace(/_/g, '/'));
        const payload = JSON.parse(json);
        return payload.uuid || payload.user_uuid || payload.sub || '';
    } catch (error) {
        return '';
    }
}

function couponAccountKey() {
    if (!getToken()) {
        return '';
    }
    return couponTokenUuid() || 'local';
}

function couponAccount() {
    const key = couponAccountKey();
    if (!key) {
        return null;
    }
    if (!couponVault.accounts[key]) {
        couponVault.accounts[key] = { codes: {} };
    }
    return couponVault.accounts[key];
}

function couponDateLabel(value) {
    if (!value) {
        return '';
    }
    const parsed = new Date(String(value).replace(' ', 'T'));
    if (isNaN(parsed.getTime())) {
        return String(value).slice(0, 10);
    }
    const month = String(parsed.getMonth() + 1).padStart(2, '0');
    const day = String(parsed.getDate()).padStart(2, '0');
    const now = new Date();
    if (parsed.getFullYear() === now.getFullYear()) {
        return month + '-' + day;
    }
    return parsed.getFullYear() + '-' + month + '-' + day;
}

function couponCodeTokens(text) {
    const tokens = [];
    const re = /(^|[^A-Za-z0-9])([A-Z0-9]{6})(?:-([A-Z0-9]{2,6}))?(?![A-Za-z0-9])/g;
    let match;
    while ((match = re.exec(text)) !== null) {
        const start = match.index + match[1].length;
        const code = match[3] ? match[2] + '-' + match[3] : match[2];
        tokens.push({ code: code, index: start });
        if (match[0].length === 0) {
            re.lastIndex += 1;
        }
    }
    return tokens;
}

function couponFindAmount(text, codeIndex) {
    const before = text.slice(Math.max(0, codeIndex - 140), codeIndex);
    const after = text.slice(codeIndex, codeIndex + 70);
    const scan = function (source) {
        const re = /([0-9]{1,6})\s*(电量|糖豆|電量)/g;
        let match;
        let last = null;
        while ((match = re.exec(source)) !== null) {
            const tail = source.slice(match.index + match[0].length);
            if (/^\s*份/.test(tail)) {
                continue;
            }
            last = {
                amount: Number(match[1]),
                unit: match[2] === '糖豆' ? '糖豆' : '电量'
            };
        }
        return last;
    };
    return scan(before) || scan(after) || null;
}

function couponIsDarenWeekly(text) {
    if (!/捏达人/.test(text)) {
        return false;
    }
    if (/(每周|本周|周奖励|周常|这周|上周)/.test(text)) {
        return true;
    }
    return /(糖豆奖励|电量奖励|奖励发放|奖励已发放)/.test(text) && /(电量|糖豆)/.test(text);
}

function couponTimeMs(value) {
    const parsed = Date.parse(String(value || '').replace(' ', 'T'));
    return isNaN(parsed) ? 0 : parsed;
}

function couponDarenOutdated(item) {
    if (!item || !(item.daren || item.assumed)) {
        return false;
    }
    const issued = couponTimeMs(item.ctime);
    if (!issued) {
        return false;
    }
    return Date.now() - issued > COUPON_DAREN_TTL_MS;
}

function couponNearKeyword(text, index, codeLength) {
    const prefix = text.slice(Math.max(0, index - 26), index);
    const lead = prefix.match(/(兑换码|兌換碼|激活码|cdkey|cdk|礼包码|专属码)([^A-Za-z0-9\n]{0,8})$/i);
    if (lead && !/稍|明天|之后|另行|公布|发放|待|即将|下周|下次/.test(lead[2])) {
        return true;
    }
    const suffix = text.slice(index + codeLength, index + codeLength + 16);
    if (/^[\s，,。、!！]*(是|为|即)?[^。；;\n]{0,6}(兑换码|兌換碼|激活码|cdkey|cdk|礼包码|专属码)/i.test(suffix)) {
        return true;
    }
    return false;
}

// 把消息正文里的 HTML 压成纯文本（保留段落/换行），用于「详情」里展示原文
function couponPlainText(title, content, limit) {
    const cap = limit === 0 ? Infinity : (limit || COUPON_TEXT_LIMIT);
    const raw = String(content || '');
    const withBreaks = raw
        .replace(/<\s*br\s*\/?\s*>/gi, '\n')
        .replace(/<\s*\/\s*(p|div|li|tr|h[1-6]|blockquote)\s*>/gi, '\n')
        .replace(/<\s*(p|div|li|tr|h[1-6]|blockquote)[^>]*>/gi, '\n')
        .replace(/<[^>]+>/g, '');
    const decoded = withBreaks
        .replace(/&nbsp;/gi, ' ')
        .replace(/&lt;/gi, '<')
        .replace(/&gt;/gi, '>')
        .replace(/&quot;/gi, '"')
        .replace(/&#39;|&apos;/gi, "'")
        .replace(/&mdash;/gi, '—')
        .replace(/&amp;/gi, '&');
    const lines = decoded
        .replace(/\r\n?/g, '\n')
        .split('\n')
        .map(function (line) { return line.replace(/[ \t]+$/g, ''); });
    const body = lines.join('\n').replace(/\n{3,}/g, '\n\n').trim();
    const head = String(title || '').trim();
    if (!head) {
        return body.slice(0, cap);
    }
    if (body.indexOf(head) === 0) {
        return body.slice(0, cap);
    }
    return (head + '\n' + body).slice(0, cap);
}

function couponExtract(messages) {
    const found = new Map();
    for (let i = 0; i < messages.length; i++) {
        const msg = messages[i];
        const title = String(msg.title || '').trim();
        const content = String(msg.content || '');
        const text = title + '\n' + content;
        if (!text.trim()) {
            continue;
        }
        if (!/兑换码|兌換碼|激活码|cdkey|cdk|礼包码|专属码/i.test(text)) {
            continue;
        }
        // 识别与金额提取都跑在「纯文本」上：HTML 标签会插在关键词和码中间，让近邻判定失败
        const plainFull = couponPlainText(title, content, 0);
        const plain = plainFull.slice(0, COUPON_TEXT_LIMIT);
        const tokens = couponCodeTokens(plainFull);
        for (let j = 0; j < tokens.length; j++) {
            const token = tokens[j];
            if (!couponNearKeyword(plainFull, token.index, token.code.length)) {
                continue;
            }
            if (/^[0-9]+$/.test(token.code)) {
                continue;
            }
            const daren = couponIsDarenWeekly(plainFull);
            let amount = couponFindAmount(plainFull, token.index);
            let assumed = false;
            if (!amount && daren) {
                amount = { amount: COUPON_DAREN_WEEKLY_CANDY, unit: '糖豆' };
                assumed = true;
            }
            const item = {
                code: token.code,
                amount: amount ? amount.amount : null,
                unit: amount ? amount.unit : '',
                assumed: assumed,
                daren: daren,
                title: title || '官方消息',
                ctime: msg.ctime || '',
                msgUuid: msg.uuid || '',
                text: plain
            };
            if (couponDarenOutdated(item)) {
                continue;
            }
            const prev = found.get(item.code);
            if (!prev) {
                found.set(item.code, item);
            } else {
                if (!prev.amount && item.amount) {
                    prev.amount = item.amount;
                    prev.unit = item.unit;
                    prev.assumed = item.assumed;
                }
                if (!prev.title && item.title) {
                    prev.title = item.title;
                }
                if (!prev.ctime && item.ctime) {
                    prev.ctime = item.ctime;
                }
                if (!prev.daren && item.daren) {
                    prev.daren = true;
                }
                if (!prev.text && item.text) {
                    prev.text = item.text;
                }
            }
        }
    }
    return Array.from(found.values());
}

function couponGainText(item) {
    if (item.gainAmount) {
        return '已入账 ' + item.gainAmount + ' ' + (item.gainUnit || '电量');
    }
    return '';
}

function couponParseGain(message) {
    const text = String(message || '');
    const match = text.match(/([0-9]{1,6})\s*(电量|糖豆|電量)/);
    if (!match) {
        return null;
    }
    return { amount: Number(match[1]), unit: match[2] === '糖豆' ? '糖豆' : '电量' };
}

function couponClassify(detail) {
    const text = String(detail || '');
    if (/过期|失效|expired/i.test(text)) {
        return 'expired';
    }
    if (/已兑换|已经兑换|已被兑换|已使用|已被使用|重复|限领|已经领取|已领取/i.test(text)) {
        return 'used';
    }
    if (/没有发现|不存在|无效|不正确|not\s*found|invalid|错误/i.test(text)) {
        return 'invalid';
    }
    return 'failed';
}

function couponShowNote(text) {
    const note = document.getElementById('coupon-note');
    if (!note) {
        return;
    }
    if (!text) {
        note.hidden = true;
        note.textContent = '';
        return;
    }
    note.hidden = false;
    note.textContent = text;
}

function couponSetEmptyCopy(scanned) {
    const empty = document.getElementById('coupon-empty');
    if (!empty) {
        return;
    }
    empty.innerHTML = '';
    const icon = document.createElement('span');
    icon.className = 'coupon-empty__icon';
    icon.textContent = scanned ? '✧' : '✦';
    icon.setAttribute('aria-hidden', 'true');
    const text = document.createElement('p');
    text.textContent = scanned ? '这次没翻到新的兑换码' : '还没有扫描过';
    text.appendChild(document.createElement('br'));
    const small = document.createElement('small');
    small.textContent = scanned
        ? '官方消息里的码都用过了，过几天再来扫一次'
        : '点「开始扫描」，我把官方消息里的兑换码都翻出来';
    text.appendChild(small);
    empty.appendChild(icon);
    empty.appendChild(text);
}

function couponCopyCode(code) {
    const done = function () {
        showToast('已复制 ' + code);
    };
    if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(code).then(done).catch(function () {
            couponFallbackCopy(code, done);
        });
    } else {
        couponFallbackCopy(code, done);
    }
}

function couponFallbackCopy(text, done) {
    const area = document.createElement('textarea');
    area.value = text;
    area.setAttribute('readonly', '');
    area.style.position = 'fixed';
    area.style.opacity = '0';
    document.body.appendChild(area);
    area.select();
    try {
        document.execCommand('copy');
        done();
    } catch (error) {
        console.warn('复制失败', error);
    }
    document.body.removeChild(area);
}

function couponRenderRow(item) {
    const li = document.createElement('li');
    const done = item.status === 'redeemed' || item.status === 'used' || item.status === 'expired' || item.status === 'invalid';
    li.className = 'coupon-item' + (done ? ' coupon-item--done' : '') + (item.amount ? '' : ' coupon-item--unknown');
    if (item.busy) {
        li.classList.add('coupon-item--busy');
    }
    li.dataset.code = item.code;

    const value = document.createElement('div');
    value.className = 'coupon-item__value';
    const num = document.createElement('span');
    num.className = 'coupon-item__num';
    num.textContent = item.amount ? String(item.amount) : '—';
    const unit = document.createElement('span');
    unit.className = 'coupon-item__unit';
    unit.textContent = item.amount ? item.unit : '待定';
    value.appendChild(num);
    value.appendChild(unit);
    if (item.daren || item.assumed) {
        const tag = document.createElement('span');
        tag.className = 'coupon-tag';
        tag.textContent = '周奖励';
        tag.title = '捏达人每周奖励（1200 电量 / ' + COUPON_DAREN_WEEKLY_CANDY + ' 糖豆），一周内有效';
        value.appendChild(tag);
    }

    const body = document.createElement('div');
    body.className = 'coupon-item__body';
    const top = document.createElement('div');
    top.className = 'coupon-item__top';
    const code = document.createElement('button');
    code.type = 'button';
    code.className = 'coupon-item__code';
    code.textContent = item.code;
    code.title = '点击复制';
    code.addEventListener('click', function () {
        couponCopyCode(item.code);
    });
    const state = document.createElement('span');
    state.className = 'coupon-state ' + (COUPON_STATUS_CLASS[item.status] || '');
    state.textContent = item.busy ? '兑换中' : (COUPON_STATUS_TEXT[item.status] || '待兑换');
    const detail = document.createElement('button');
    detail.type = 'button';
    detail.className = 'coupon-item__detail';
    detail.textContent = '详情';
    detail.title = '查看这条兑换码所在的完整消息';
    detail.addEventListener('click', function () {
        couponShowDetail(item.code);
    });
    top.appendChild(code);
    top.appendChild(detail);
    top.appendChild(state);

    const src = document.createElement('p');
    src.className = 'coupon-item__src';
    const dateLabel = couponDateLabel(item.ctime);
    src.textContent = (item.title || '官方消息') + (dateLabel ? ' · ' + dateLabel : '');

    body.appendChild(top);
    body.appendChild(src);

    const gain = couponGainText(item);
    if (gain) {
        const gainEl = document.createElement('p');
        gainEl.className = 'coupon-item__gain';
        gainEl.textContent = gain;
        body.appendChild(gainEl);
    } else if (item.status === 'used' && item.rewardMessage) {
        const gainEl = document.createElement('p');
        gainEl.className = 'coupon-item__gain';
        gainEl.textContent = String(item.rewardMessage).slice(0, 40);
        body.appendChild(gainEl);
    } else if (item.autoExpired) {
        const noteEl = document.createElement('p');
        noteEl.className = 'coupon-item__gain coupon-item__gain--muted';
        noteEl.textContent = '超过一周有效期，自动标记为过期';
        body.appendChild(noteEl);
    }

    li.appendChild(value);
    li.appendChild(body);

    if (item.status === 'pending' || item.status === 'failed') {
        const action = document.createElement('button');
        action.type = 'button';
        action.className = 'coupon-item__btn';
        action.textContent = '兑换';
        action.disabled = couponRedeeming || couponScanning;
        action.addEventListener('click', function () {
            couponShowConfirm([item.code]);
        });
        li.appendChild(action);
    }

    return li;
}

function couponShowDetail(code) {
    const account = couponAccount();
    const item = account && account.codes ? account.codes[code] : null;
    const modal = document.getElementById('coupon-detail-modal');
    if (!item || !modal) {
        return;
    }
    const codeEl = document.getElementById('coupon-detail-code');
    const stateEl = document.getElementById('coupon-detail-state');
    const srcEl = document.getElementById('coupon-detail-src');
    const textEl = document.getElementById('coupon-detail-text');
    if (codeEl) {
        codeEl.textContent = item.code;
    }
    if (stateEl) {
        stateEl.textContent = item.busy ? '兑换中' : (COUPON_STATUS_TEXT[item.status] || '待兑换');
        stateEl.className = 'coupon-state ' + (COUPON_STATUS_CLASS[item.status] || '');
    }
    if (srcEl) {
        const dateLabel = couponDateLabel(item.ctime);
        srcEl.textContent = (item.title || '官方消息') + (dateLabel ? ' · ' + dateLabel : '');
    }
    if (textEl) {
        const raw = String(item.text || '').trim();
        if (raw) {
            textEl.textContent = raw;
            textEl.classList.remove('coupon-detail-text--empty');
        } else {
            textEl.textContent = '这条记录是旧版扫描保存的，没有留下原文。重新扫描一次就能补上。';
            textEl.classList.add('coupon-detail-text--empty');
        }
    }
    modal.classList.add('show');
}

function closeCouponDetail() {
    const modal = document.getElementById('coupon-detail-modal');
    if (modal) {
        modal.classList.remove('show');
    }
}

async function couponFetchBalance() {
    const token = getToken();
    if (!token) {
        return null;
    }
    const headers = { 'x-token': token, 'x-platform': 'nieta-app/web' };
    try {
        const results = await Promise.all([
            fetch(API_BASE + '/v2/user/ap_info', { headers: headers }),
            fetch(API_BASE + '/v1/exposure/candy-account', { headers: headers })
        ]);
        if (!results[0].ok || !results[1].ok) {
            return null;
        }
        const apInfo = await results[0].json();
        const candyInfo = await results[1].json();
        const power = (Number(apInfo.ap) || 0) + (Number(apInfo.temp_ap) || 0);
        const candy = Number(candyInfo.total_candy) || 0;
        if (!Number.isFinite(power) || !Number.isFinite(candy)) {
            return null;
        }
        return { power: power, candy: candy };
    } catch (error) {
        console.warn('读取账户余额失败', error);
        return null;
    }
}

function couponGainRow(label, power, candy, emptyText) {
    const row = document.createElement('div');
    row.className = 'coupon-gain__row';
    const name = document.createElement('span');
    name.className = 'coupon-gain__label';
    name.textContent = label;
    row.appendChild(name);

    const value = document.createElement('span');
    value.className = 'coupon-gain__value';
    if (power > 0) {
        const powerEl = document.createElement('span');
        powerEl.className = 'coupon-gain__power';
        powerEl.textContent = '⚡ +' + power + ' 电量';
        value.appendChild(powerEl);
    }
    if (candy > 0) {
        const candyEl = document.createElement('span');
        candyEl.className = 'coupon-gain__candy';
        candyEl.textContent = '🍬 +' + candy + ' 糖豆';
        value.appendChild(candyEl);
    }
    if (!power && !candy) {
        const none = document.createElement('span');
        none.className = 'coupon-gain__meta';
        none.textContent = emptyText || '没有检测到余额变化';
        value.appendChild(none);
    }
    row.appendChild(value);
    return row;
}

function couponRenderGain() {
    const box = document.getElementById('coupon-gain');
    if (!box) {
        return;
    }
    const account = couponAccount();
    const gain = account && account.gain;
    if (!gain || !gain.total) {
        box.hidden = true;
        box.innerHTML = '';
        return;
    }
    const total = gain.total;
    if (!total.power && !total.candy) {
        box.hidden = true;
        box.innerHTML = '';
        return;
    }
    box.hidden = false;
    box.innerHTML = '';
    const totalRow = couponGainRow('累计实得', total.power, total.candy);
    const meta = document.createElement('span');
    meta.className = 'coupon-gain__meta';
    meta.textContent = '按余额变化统计 · 共 ' + (total.count || 0) + ' 次兑换';
    totalRow.appendChild(meta);
    box.appendChild(totalRow);
    if (gain.last && (total.count || 0) > (gain.last.count || 0)) {
        box.appendChild(couponGainRow('本次实得', gain.last.power, gain.last.candy, '这次没检测到变化'));
    }
}

function couponRender() {
    const list = document.getElementById('coupon-list');
    const empty = document.getElementById('coupon-empty');
    const summary = document.getElementById('coupon-summary');
    const foot = document.getElementById('coupon-foot');
    if (!list || !empty || !summary || !foot) {
        return;
    }

    couponSweepDaren();
    const account = couponAccount();
    const codes = account ? Object.values(account.codes) : [];
    const scanned = Boolean(account && account.scannedAt);

    if (!codes.length) {
        list.hidden = true;
        list.innerHTML = '';
        summary.hidden = true;
        summary.innerHTML = '';
        foot.hidden = true;
        empty.hidden = false;
        couponRenderGain();
        couponSetEmptyCopy(scanned);
        return;
    }

    empty.hidden = true;
    list.hidden = false;
    list.innerHTML = '';

    const order = { pending: 0, failed: 1, redeemed: 2, used: 2, expired: 3, invalid: 3 };
    const sorted = codes.slice().sort(function (a, b) {
        const oa = order[a.status] === undefined ? 4 : order[a.status];
        const ob = order[b.status] === undefined ? 4 : order[b.status];
        if (oa !== ob) {
            return oa - ob;
        }
        const ta = Date.parse(String(a.ctime || '').replace(' ', 'T')) || 0;
        const tb = Date.parse(String(b.ctime || '').replace(' ', 'T')) || 0;
        return tb - ta;
    });

    for (let i = 0; i < sorted.length; i++) {
        list.appendChild(couponRenderRow(sorted[i]));
    }

    const pending = codes.filter(function (item) { return item.status === 'pending'; });
    const used = codes.filter(function (item) { return item.status === 'redeemed' || item.status === 'used'; });
    const gains = { 电量: 0, 糖豆: 0 };
    used.forEach(function (item) {
        if (item.gainAmount) {
            const unit = item.gainUnit === '糖豆' ? '糖豆' : '电量';
            gains[unit] += Number(item.gainAmount) || 0;
        }
    });

    summary.hidden = false;
    summary.innerHTML = '';
    const chipPending = document.createElement('span');
    chipPending.className = 'coupon-chip coupon-chip--accent';
    chipPending.innerHTML = '待兑换 <b>' + pending.length + '</b>';
    summary.appendChild(chipPending);

    const chipUsed = document.createElement('span');
    chipUsed.className = 'coupon-chip';
    chipUsed.innerHTML = '已使用 <b>' + used.length + '</b>';
    summary.appendChild(chipUsed);

    if (gains.电量) {
        const chipPower = document.createElement('span');
        chipPower.className = 'coupon-chip';
        chipPower.textContent = '⚡ ' + gains.电量 + ' 电量';
        summary.appendChild(chipPower);
    }
    if (gains.糖豆) {
        const chipBean = document.createElement('span');
        chipBean.className = 'coupon-chip';
        chipBean.textContent = '🍬 ' + gains.糖豆 + ' 糖豆';
        summary.appendChild(chipBean);
    }
    if (!gains.电量 && !gains.糖豆) {
        const chipTotal = document.createElement('span');
        chipTotal.className = 'coupon-chip coupon-chip--plain';
        chipTotal.textContent = '共 ' + codes.length + ' 个码';
        summary.appendChild(chipTotal);
    }

    const scanBtn = document.getElementById('coupon-scan-btn');
    if (scanBtn && !couponScanning) {
        scanBtn.textContent = scanned ? '再扫一次' : '开始扫描';
    }

    couponRenderGain();

    foot.hidden = false;
    const redeemAll = document.getElementById('coupon-redeem-all');
    if (redeemAll) {
        redeemAll.disabled = couponRedeeming || couponScanning || pending.length === 0;
        if (!couponRedeeming) {
            redeemAll.textContent = pending.length ? '兑换全部（' + pending.length + '）' : '没有待兑换的码';
        }
    }
}

function couponConfirmSummary(pending) {
    let power = 0;
    let bean = 0;
    let unknown = 0;
    pending.forEach(function (item) {
        if (!item.amount) {
            unknown += 1;
            return;
        }
        if (item.unit === '糖豆') {
            bean += Number(item.amount) || 0;
        } else {
            power += Number(item.amount) || 0;
        }
    });
    const parts = [];
    if (power) {
        parts.push('⚡ ' + power + ' 电量');
    }
    if (bean) {
        parts.push('🍬 ' + bean + ' 糖豆');
    }
    if (unknown) {
        parts.push(unknown + ' 个数量待定');
    }
    return parts.join(' · ');
}

function couponShowConfirm(codes) {
    const box = document.getElementById('coupon-confirm');
    const text = document.getElementById('coupon-confirm-text');
    const account = couponAccount();
    if (!box || !text || !account) {
        return;
    }
    const targets = codes.filter(function (code) {
        return Boolean(account.codes[code]);
    });
    if (!targets.length) {
        return;
    }
    if (targets.length === 1) {
        const item = account.codes[targets[0]];
        const gain = item.amount
            ? '（' + (item.unit === '糖豆' ? '🍬 ' : '⚡ ') + item.amount + ' ' + item.unit + (item.daren || item.assumed ? ' · 捏达人周奖励' : '') + '）'
            : '（数量待定）';
        text.textContent = '将兑换 ' + targets[0] + gain + '，兑换后不可撤销，确认继续？';
    } else {
        const items = targets.map(function (code) { return account.codes[code]; });
        const summary = couponConfirmSummary(items);
        text.textContent = '将依次兑换 ' + targets.length + ' 个码' + (summary ? '：' + summary : '') + '。兑换后不可撤销，确认继续？';
    }
    couponConfirmTargets = targets;
    box.hidden = false;
    couponConfirmOpen = true;
}

function couponHideConfirm() {
    const box = document.getElementById('coupon-confirm');
    if (box) {
        box.hidden = true;
    }
    couponConfirmOpen = false;
}

async function couponRedeemCodes(codes) {
    if (couponRedeeming) {
        return;
    }
    const token = getToken();
    if (!token) {
        couponShowNote('请先登录后再兑换');
        return;
    }
    const account = couponAccount();
    if (!account) {
        couponShowNote('请先登录后再兑换');
        return;
    }
    const targets = codes.filter(function (code) {
        return account.codes[code] && account.codes[code].status !== 'redeemed';
    });
    if (!targets.length) {
        return;
    }

    couponRedeeming = true;
    couponHideConfirm();
    couponShowNote('');
    const scanBtn = document.getElementById('coupon-scan-btn');
    const redeemAll = document.getElementById('coupon-redeem-all');
    if (scanBtn) {
        scanBtn.disabled = true;
    }
    if (redeemAll) {
        redeemAll.disabled = true;
    }

    let success = 0;
    let failed = 0;
    let power = 0;
    let bean = 0;
    let measured = null;
    const balanceBefore = await couponFetchBalance();

    try {
        for (let i = 0; i < targets.length; i++) {
            const code = targets[i];
            const item = account.codes[code];
            item.busy = true;
            couponRender();
            if (redeemAll) {
                redeemAll.textContent = '兑换中 ' + (i + 1) + '/' + targets.length + '…';
            }

            let result;
            try {
                result = await couponFetchRedeem(code);
            } catch (error) {
                item.busy = false;
                item.status = 'failed';
                item.failDetail = String(error && error.message ? error.message : error);
                failed += 1;
                couponSaveVault();
                couponRender();
                await couponSleep(COUPON_REDEEM_GAP);
                continue;
            }

            item.busy = false;
            if (result.ok) {
                item.status = 'redeemed';
                item.redeemedAt = Date.now();
                item.couponName = result.data.coupon_name || '';
                item.rewardMessage = result.data.reward_message || '';
                const gain = couponParseGain(item.rewardMessage);
                if (gain) {
                    item.gainAmount = gain.amount;
                    item.gainUnit = gain.unit;
                    if (!item.amount) {
                        item.amount = gain.amount;
                        item.unit = gain.unit;
                    }
                } else if (item.amount) {
                    item.gainAmount = item.amount;
                    item.gainUnit = item.unit;
                }
                success += 1;
                if (item.gainAmount) {
                    if (item.gainUnit === '糖豆') {
                        bean += Number(item.gainAmount) || 0;
                    } else {
                        power += Number(item.gainAmount) || 0;
                    }
                }
            } else if (result.status === 403) {
                couponShowNote('登录已失效，请重新登录后再兑换');
                item.status = 'failed';
                item.failDetail = result.detail;
                failed += 1;
                couponSaveVault();
                couponRender();
                break;
            } else {
                item.status = couponClassify(result.detail);
                item.failDetail = result.detail;
                item.redeemedAt = Date.now();
                failed += 1;
            }

            couponSaveVault();
            couponRender();
            if (i < targets.length - 1) {
                await couponSleep(COUPON_REDEEM_GAP);
            }
        }

        if (success) {
            await couponSleep(700);
            const balanceAfter = await couponFetchBalance();
            if (balanceBefore && balanceAfter) {
                const powerGain = Math.max(0, balanceAfter.power - balanceBefore.power);
                const candyGain = Math.max(0, balanceAfter.candy - balanceBefore.candy);
                measured = { power: powerGain, candy: candyGain, at: Date.now(), count: success };
                const store = account.gain && typeof account.gain === 'object' ? account.gain : {};
                store.last = measured;
                store.total = store.total && typeof store.total === 'object' ? store.total : { power: 0, candy: 0, count: 0 };
                store.total.power = (Number(store.total.power) || 0) + powerGain;
                store.total.candy = (Number(store.total.candy) || 0) + candyGain;
                store.total.count = (Number(store.total.count) || 0) + success;
                store.at = Date.now();
                account.gain = store;
                couponSaveVault();
                couponRender();
            }
        }

    } finally {
        couponRedeeming = false;
        if (scanBtn) {
            scanBtn.disabled = false;
        }
        if (redeemAll) {
            redeemAll.disabled = false;
        }
        couponRender();
    }

    const measuredGain = measured && (measured.power || measured.candy);
    const parts = [];
    if (success) {
        parts.push('✓ ' + success + ' 个兑换码成功');
    }
    if (measuredGain) {
        if (measured.power) {
            parts.push('⚡ ' + measured.power + ' 电量');
        }
        if (measured.candy) {
            parts.push('🍬 ' + measured.candy + ' 糖豆');
        }
    } else {
        if (power) {
            parts.push(power + ' 电量');
        }
        if (bean) {
            parts.push(bean + ' 糖豆');
        }
    }
    if (failed) {
        parts.push(failed + ' 个失败');
    }
    showToast(parts.join(' · ') || '没有可兑换的码');
    if (failed && !success) {
        couponShowNote('这次没能兑成，兑换码可能已经过期或被别人领走了');
    }
}

async function couponFetchRedeem(code) {
    const token = getToken();
    const res = await fetch(API_BASE + '/v1/coupon/redeem', {
        method: 'POST',
        headers: {
            'x-token': token,
            'x-platform': 'nieta-app/web',
            'Content-Type': 'application/json'
        },
        body: JSON.stringify({ coupon_code: code })
    });
    const raw = await res.text();
    let data = null;
    try {
        data = JSON.parse(raw);
    } catch (error) {
        data = null;
    }
    if (res.ok) {
        return { ok: true, data: data || {} };
    }
    let detail = data && (data.detail || data.message);
    if (detail && typeof detail !== 'string') {
        detail = JSON.stringify(detail);
    }
    return { ok: false, status: res.status, detail: detail || raw || ('HTTP ' + res.status) };
}

function couponSweepDaren() {
    const account = couponAccount();
    if (!account) {
        return false;
    }
    let changed = false;
    Object.keys(account.codes).forEach(function (key) {
        const entry = account.codes[key];
        if (entry && entry.status === 'pending' && couponDarenOutdated(entry)) {
            entry.status = 'expired';
            entry.autoExpired = true;
            changed = true;
        }
    });
    if (changed) {
        couponSaveVault();
    }
    return changed;
}

function couponMerge(found) {
    const account = couponAccount();
    if (!account) {
        return { added: 0, total: 0 };
    }
    couponSweepDaren();
    let added = 0;
    found.forEach(function (item) {
        const prev = account.codes[item.code];
        if (prev) {
            if (!prev.amount && item.amount) {
                prev.amount = item.amount;
                prev.unit = item.unit;
                prev.assumed = Boolean(item.assumed);
            }
            if (!prev.daren && item.daren) {
                prev.daren = true;
            }
            if (!prev.title && item.title) {
                prev.title = item.title;
            }
            if (!prev.ctime && item.ctime) {
                prev.ctime = item.ctime;
            }
            if (!prev.msgUuid && item.msgUuid) {
                prev.msgUuid = item.msgUuid;
            }
            if (!prev.text && item.text) {
                prev.text = item.text;
            }
            return;
        }
        account.codes[item.code] = {
            code: item.code,
            amount: item.amount,
            unit: item.unit,
            assumed: Boolean(item.assumed),
            daren: Boolean(item.daren),
            title: item.title,
            ctime: item.ctime,
            msgUuid: item.msgUuid,
            text: item.text || '',
            status: 'pending',
            addedAt: Date.now()
        };
        added += 1;
    });
    couponSaveVault();
    return { added: added, total: Object.keys(account.codes).length };
}

function couponSetScanning(active, label) {
    couponScanning = active;
    const btn = document.getElementById('coupon-scan-btn');
    const progress = document.getElementById('coupon-progress');
    const labelEl = document.getElementById('coupon-progress-label');
    if (btn) {
        btn.disabled = active;
        if (active) {
            btn.textContent = '扫描中…';
        } else {
            const acc = couponAccount();
            btn.textContent = acc && acc.scannedAt ? '再扫一次' : '开始扫描';
        }
    }
    if (progress) {
        progress.hidden = !active;
    }
    if (labelEl && label) {
        labelEl.textContent = label;
    }
    const empty = document.getElementById('coupon-empty');
    if (active && empty) {
        empty.hidden = true;
    }
}

async function couponScan() {
    if (couponScanning || couponRedeeming) {
        return;
    }
    const token = getToken();
    if (!token) {
        couponShowNote('请先登录后再扫描');
        return;
    }
    couponShowNote('');
    couponHideConfirm();
    couponSetScanning(true, '正在读取消息…');

    const messages = new Map();
    const cutoff = Date.now() - COUPON_MAX_AGE_MS;

    try {
        for (let s = 0; s < COUPON_SECTIONS.length; s++) {
            const section = COUPON_SECTIONS[s];
            let page = 0;
            let stop = false;
            while (!stop && page < 40) {
                const labelEl = document.getElementById('coupon-progress-label');
                if (labelEl) {
                    labelEl.textContent = '正在读取' + section.label + ' · 第 ' + (page + 1) + ' 页';
                }
                const url = API_BASE + '/v1/message/message-list?section=' + section.id + '&page_index=' + page + '&page_size=' + COUPON_PAGE_SIZE;
                const res = await fetch(url, {
                    headers: {
                        'x-token': token,
                        'x-platform': 'nieta-app/web'
                    }
                });
                if (res.status === 403) {
                    throw new Error('登录已失效，请重新登录');
                }
                if (!res.ok) {
                    throw new Error('消息接口返回 ' + res.status);
                }
                const data = await res.json();
                const list = data.list || [];
                for (let i = 0; i < list.length; i++) {
                    if (!messages.has(list[i].uuid)) {
                        messages.set(list[i].uuid, list[i]);
                    }
                }
                if (list.length < COUPON_PAGE_SIZE) {
                    stop = true;
                } else {
                    const oldest = list[list.length - 1];
                    const parsed = Date.parse(String(oldest && oldest.ctime ? oldest.ctime : '').replace(' ', 'T'));
                    if (parsed && parsed < cutoff) {
                        stop = true;
                    }
                }
                page += 1;
                if (!stop) {
                    await couponSleep(COUPON_SCAN_GAP);
                }
            }
        }

        const found = couponExtract(Array.from(messages.values()));
        const account = couponAccount();
        if (account) {
            account.scannedAt = Date.now();
        }
        const merged = couponMerge(found);
        couponRender();
        if (merged.added) {
            showToast('发现 ' + merged.added + ' 个新兑换码');
        } else {
            showToast('没有发现新的兑换码');
        }
    } catch (error) {
        couponShowNote(error && error.message ? error.message : '扫描失败，请稍后再试');
    } finally {
        couponSetScanning(false);
        couponRender();
    }
}

function couponClearRecords() {
    const account = couponAccount();
    if (!account) {
        return;
    }
    account.codes = {};
    account.scannedAt = 0;
    delete account.gain;
    couponSaveVault();
    couponHideConfirm();
    couponRender();
    showToast('已清空兑换码记录');
}

function setupCouponVault() {
    couponVault = couponLoadVault();
    couponRender();

    const scanBtn = document.getElementById('coupon-scan-btn');
    if (scanBtn) {
        scanBtn.addEventListener('click', function () {
            couponScan();
        });
    }

    const redeemAll = document.getElementById('coupon-redeem-all');
    if (redeemAll) {
        redeemAll.addEventListener('click', function () {
            const account = couponAccount();
            if (!account || couponRedeeming) {
                return;
            }
            const pending = Object.values(account.codes).filter(function (item) {
                return item.status === 'pending';
            });
            if (!pending.length) {
                couponShowNote('没有待兑换的码');
                return;
            }
            couponShowConfirm(pending.map(function (item) { return item.code; }));
        });
    }

    const confirmYes = document.getElementById('coupon-confirm-yes');
    if (confirmYes) {
        confirmYes.addEventListener('click', function () {
            if (!couponConfirmTargets.length) {
                couponHideConfirm();
                return;
            }
            couponRedeemCodes(couponConfirmTargets.slice());
        });
    }

    const confirmNo = document.getElementById('coupon-confirm-no');
    if (confirmNo) {
        confirmNo.addEventListener('click', function () {
            couponHideConfirm();
        });
    }

    const clearBtn = document.getElementById('coupon-clear');
    if (clearBtn) {
        clearBtn.addEventListener('click', function () {
            if (!couponClearArmed) {
                couponClearArmed = true;
                clearBtn.textContent = '再点一次清空';
                clearTimeout(couponClearTimer);
                couponClearTimer = setTimeout(function () {
                    couponClearArmed = false;
                    clearBtn.textContent = '清空记录';
                }, 2600);
                return;
            }
            clearTimeout(couponClearTimer);
            couponClearArmed = false;
            clearBtn.textContent = '清空记录';
            couponClearRecords();
        });
    }

    document.querySelectorAll('.nav-link[data-page="tools"]').forEach(function (link) {
        link.addEventListener('click', function () {
            couponRender();
        });
    });
}

// ============ 初始化 ============

function init() {
    console.log('初始化应用...');

    // 设置 UI 组件
    setupNavigation();
    setupLogin();
    setupTagSearch();
    setupClickOutside();
    setupLikeButtons();
    setupRanking();
    setupUUIDSearch();
    setupCheckin();
    setupMultiCheckin();
    setupStats();
    setupCouponVault();
    setupGallery();
    setupCreations();
    setupExport();
    setupDanbooruExplorer();
    setupTranslate();
    setupBackToTop();
    syncNavBusy();
    loadHotTags();

    // 历史标签
    renderTagHistory();
    const toggleHistoryBtn = document.getElementById('toggle-history-btn');
    if (toggleHistoryBtn) {
        toggleHistoryBtn.addEventListener('click', toggleTagHistoryFold);
    }

    // 新增:用户点赞相关
    initUserSearch();
    initUserConfirm();
    setupFollowPanel();
    renderUserQueue();

    // 渲染已保存的标签
    renderTags();

    // 检查登录状态
    const token = getToken();
    if (token) {
        console.log('发现已保存的 Token,加载用户信息...');
        loadUserProfile().then((profile) => {
            const loginModal = document.getElementById('login-modal');
            if (profile) {
                // 登录成功，关闭弹窗
                console.log('登录成功，关闭登录窗口');
                if (loginModal) {
                    loginModal.classList.remove('show');
                }
            } else {
                // 登录失败（token无效/过期），显示登录窗口
                console.log('登录失败，显示登录窗口');
                if (loginModal) {
                    loginModal.classList.add('show');
                }
            }
        });
    } else {
        console.log('未登录,显示登录窗口');
        const loginModal = document.getElementById('login-modal');
        if (loginModal) {
            loginModal.classList.add('show');
        }
    }

    console.log('初始化完成');

    // 初始化超时设置
    const timeoutDurationSelect = document.getElementById('timeout-duration');
    const timeoutScopeSelect = document.getElementById('timeout-scope');
    if (timeoutDurationSelect) {
        timeoutDurationSelect.addEventListener('change', (e) => {
            timeoutDuration = parseInt(e.target.value);
            console.log('超时时间设置为:', timeoutDuration, '分钟');
        });
    }
    if (timeoutScopeSelect) {
        timeoutScopeSelect.addEventListener('change', (e) => {
            timeoutScope = e.target.value;
            console.log('超时范围设置为:', timeoutScope);
        });
    }
}

// DOM 加载完成后初始化
if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
} else {
    init();
}

// ============ 图片筛选 & 词条归类 ============


// ============ 图片详情弹窗 ============

let currentPromptsText = '';
let currentImageRaw = '';
let imageRawMode = false;
const MODEL_SERIES_LABEL = {
    '1_sd15': '模型一 SD1.5',
    '2_netaxl': '模型二 NetaXL',
    '3_noobxl': '模型三 NoobXL',
    '5_lumina': '模型五 Lumina',
    '7_qwen_edit': 'Qwen Edit',
    '8_image_edit': '旧捏捏 8_image_edit',
    '9_image_edit_bravo': '捏捏 9_image_edit_bravo'
};

// 图片详情里模型字段经常缺失（接口没返回），退回用工作流 sub_type 推断
function resolveModelText(input) {
    const cms = (input && input.context_model_series) || '';
    if (cms && cms !== '0_null') {
        return MODEL_SERIES_LABEL[cms] || cms;
    }
    const rawPrompt = (input && input.rawPrompt) || [];
    const keys = Object.keys(MODEL_SERIES_LABEL).sort((a, b) => b.length - a.length);
    for (const item of rawPrompt) {
        const sub = String(item.sub_type || '');
        // sub_type 形如 "comfy_workflow,3_noobxl/图生图/特征迁移"，模型代号后面还挂着工作流路径
        const seg = sub.split(',').find(s => /^[\d]_/.test(s.trim())) || '';
        const hit = keys.find(k => seg.trim().startsWith(k));
        if (hit) {
            return MODEL_SERIES_LABEL[hit] + '（据工作流推断）';
        }
    }
    if (cms === '0_null') return '未知（接口返回 0_null）';
    return '未知（接口没有返回模型字段）';
}

function renderImagePrompts() {
    const labelEl = document.getElementById('image-detail-label');
    const boxEl = document.getElementById('detail-prompts');
    if (labelEl) labelEl.textContent = imageRawMode ? '原始信息' : '词条';
    if (!boxEl) return;
    boxEl.classList.toggle('is-raw', imageRawMode);
    if (imageRawMode) {
        boxEl.textContent = currentImageRaw || '暂无原始信息';
    } else {
        boxEl.textContent = currentPromptsText || '无词条';
    }
}

function toggleImageRaw() {
    if (!currentImageRaw) return;
    imageRawMode = !imageRawMode;
    renderImagePrompts();
}

async function showImageDetail(uuid, event) {
    // 阻止事件冒泡,避免触发 URL 复制
    if (event) {
        event.stopPropagation();
    }

    const modal = document.getElementById('image-detail-modal');
    const modelEl = document.getElementById('detail-model');
    const seedEl = document.getElementById('detail-seed');
    const promptsEl = document.getElementById('detail-prompts');

    if (!modal || !modelEl || !seedEl || !promptsEl) {
        console.error('图片详情弹窗元素不存在');
        return;
    }

    // 显示加载状态
    modelEl.textContent = '加载中...';
    seedEl.textContent = '-';
    promptsEl.textContent = '';
    currentPromptsText = '';
    currentImageRaw = '';
    imageRawMode = false;
    const labelEl = document.getElementById('image-detail-label');
    if (labelEl) labelEl.textContent = '词条';
    promptsEl.classList.remove('is-raw');
    modal.classList.add('show');

    try {
        const token = getToken();
        if (!token) {
            promptsEl.textContent = '请先登录';
            return;
        }

        // 调用详情 API
        const res = await fetch(`https://api.talesofai.cn/v1/artifact/artifact-detail?uuids=${uuid}&is_brief_only=false`, {
            headers: {
                'x-token': token,
                'x-platform': 'nieta-app/web'
            }
        });

        const data = await res.json();
        if (!data || !data[0]) {
            promptsEl.textContent = '未找到图片详情';
            return;
        }

        const detail = data[0];
        const input = detail.input || {};
        currentImageRaw = JSON.stringify(detail, null, 2);

        // 显示模型(优先 context_model_series，缺失时用工作流 sub_type 推断)
        modelEl.textContent = resolveModelText(input);

        // 显示种子
        seedEl.textContent = input.seed !== undefined ? input.seed : '未知';

        // 显示词条(带权重,格式与批量导出的提示词.txt 一致)
        currentPromptsText = formatRawPromptText(input.rawPrompt, ',');
        renderImagePrompts();

    } catch (e) {
        console.error('获取图片详情失败:', e);
        promptsEl.textContent = `获取失败:${e.message}`;
    }
}

function copyPrompts() {
    const text = imageRawMode ? currentImageRaw : currentPromptsText;
    if (!text) {
        showToast(imageRawMode ? '暂无原始信息' : '暂无可复制的词条');
        return;
    }

    navigator.clipboard.writeText(text).then(() => {
        showToast(imageRawMode ? '已复制原始信息' : '已复制词条');
    }).catch(() => {
        showToast('复制失败');
    });
}

function closeImageDetail() {
    const modal = document.getElementById('image-detail-modal');
    if (modal) {
        modal.classList.remove('show');
    }
}

// 点击弹窗外部关闭
document.addEventListener('click', (e) => {
    const modal = document.getElementById('image-detail-modal');
    if (modal && e.target === modal) {
        closeImageDetail();
    }
});




// ============ Danbooru 标签探索 ============

let danbooruCurrentPage = 1;
let danbooruCurrentTags = [];
let danbooruAllPosts = [];
const DANBOoru_POSTS_PER_PAGE = 20;
const DANBOORU_MAX_POSTS = 200;

// —— 离线快照兜底 ——
// safebooru.donmai.us 在部分网络会被 Cloudflare 的托管挑战挡住（403 + cf-mitigated: challenge），
// 浏览器里就表现为「加载失败:Failed to fetch」。这种情况下改用同源的 danbooru-cache.json 快照，
// 图片仍直连 safebooru.org（danbooru 镜像，标签体系一致）。
const DANBOORU_LIVE_TIMEOUT = 6000;
const DANBOORU_SNAPSHOT_URL = 'danbooru-cache.json';
const DANBOORU_ORIGIN = 'https://safebooru.donmai.us';
const DANBOORU_MIRROR = 'https://safebooru.org';
let danbooruLiveState = 'unknown';    // unknown | live | snapshot
let danbooruResultMode = 'live';      // 当前这批结果来自 live 还是 snapshot
let danbooruSnapshotRaw = null;
let danbooruSnapshotPromise = null;
let danbooruSnapshotPosts = null;
const danbooruPostIndex = new Map();  // id -> post，快照模式下详情弹窗直接查这里

// 已选词条管理
let selectedTagsSet = new Set();

// 搜索图片(使用 Safebooru API,国内可访问)
async function searchDanbooruPosts(tags, page = 1) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), DANBOORU_LIVE_TIMEOUT);
    try {
        const response = await fetch(
            `https://safebooru.donmai.us/posts.json?tags=${tags.join('+')}&limit=${DANBOoru_POSTS_PER_PAGE}&page=${page}`,
            { signal: controller.signal }
        );

        if (!response.ok) {
            throw new Error(`API 请求失败:${response.status}`);
        }

        const posts = await response.json();
        return posts;
    } finally {
        clearTimeout(timer);
    }
}

// 获取帖子详情
async function getPostDetail(postId) {
    const response = await fetch(
        `https://safebooru.donmai.us/posts/${postId}.json`
    );

    if (!response.ok) {
        throw new Error(`获取详情失败:${response.status}`);
    }

    return await response.json();
}

// 快照行 -> 与 danbooru API 同形的 post 对象
// 行结构：[id, dir, hash, ext, width, height, rating, hasSample, tags]
function danbooruSnapshotToPost(row) {
    const [id, dir, hash, ext, w, h, rating, hasSample, tags] = row;
    const file = `${DANBOORU_MIRROR}/images/${dir}/${hash}.${ext}`;
    const sample = hasSample ? `${DANBOORU_MIRROR}/samples/${dir}/sample_${hash}.jpg` : file;
    return {
        id,
        preview_file_url: `${DANBOORU_MIRROR}/thumbnails/${dir}/thumbnail_${hash}.jpg`,
        sample_file_url: sample,
        large_file_url: sample,
        file_url: file,
        image_width: w,
        image_height: h,
        rating,
        score: null,
        fav_count: 0,
        tag_string_general: tags,
        _snapshot: true
    };
}

async function loadDanbooruSnapshot() {
    if (danbooruSnapshotPosts) return danbooruSnapshotPosts;
    if (danbooruSnapshotPromise) return danbooruSnapshotPromise;
    danbooruSnapshotPromise = (async () => {
        const res = await fetch(DANBOORU_SNAPSHOT_URL, { cache: 'no-cache' });
        if (!res.ok) throw new Error(`快照请求失败:${res.status}`);
        danbooruSnapshotRaw = await res.json();
        danbooruSnapshotPosts = (danbooruSnapshotRaw.posts || []).map(danbooruSnapshotToPost);
        return danbooruSnapshotPosts;
    })();
    try {
        return await danbooruSnapshotPromise;
    } catch (e) {
        danbooruSnapshotPromise = null;
        throw e;
    }
}

// 在快照里做本地标签检索：空格分隔、多个标签取交集、-tag 排除、rating:xxx 限定分级
function danbooruSnapshotSearch(tags) {
    const include = [];
    const exclude = [];
    const ratings = [];
    for (const rawTag of tags) {
        const t = String(rawTag || '').trim().toLowerCase();
        if (!t) continue;
        if (t.startsWith('rating:')) { ratings.push(t.slice(7)); continue; }
        if (t.startsWith('-')) exclude.push(t.slice(1));
        else include.push(t);
    }
    const posts = danbooruSnapshotPosts || [];
    return posts.filter(post => {
        const text = post._tagText || (post._tagText = ` ${post.tag_string_general} `);
        if (ratings.length) {
            const ok = ratings.some(r => post.rating === (r === 'safe' ? 's' : r.charAt(0)) || post.rating === r.charAt(0));
            if (!ok) return false;
        }
        for (const t of include) {
            if (!text.includes(` ${t} `)) return false;
        }
        for (const t of exclude) {
            if (text.includes(` ${t} `)) return false;
        }
        return true;
    });
}

function danbooruSnapshotNote(matched) {
    const note = document.getElementById('danbooru-source-note');
    if (!note) return;
    if (danbooruResultMode !== 'snapshot' || !danbooruSnapshotRaw) {
        note.hidden = true;
        note.innerHTML = '';
        return;
    }
    const when = new Date(danbooruSnapshotRaw.updated || Date.now());
    const pad = (n) => String(n).padStart(2, '0');
    const stamp = isNaN(when.getTime())
        ? '未知时间'
        : `${pad(when.getMonth() + 1)}-${pad(when.getDate())} ${pad(when.getHours())}:${pad(when.getMinutes())}`;
    const total = (danbooruSnapshotRaw.posts || []).length;
    const matchedText = typeof matched === 'number' ? ` · 匹配 ${matched} 张` : '';
    const originUrl = `${DANBOORU_ORIGIN}/posts?tags=${encodeURIComponent(danbooruCurrentTags.join(' '))}`;
    note.innerHTML = `<span class="danbooru-source-note__dot"></span><span class="danbooru-source-note__text">原站接口被 Cloudflare 拦截，已切到离线快照 · ${stamp} 更新 · 共 ${total} 张${matchedText}</span><span class="danbooru-source-note__links"><a class="danbooru-source-note__link" href="${originUrl}" target="_blank" rel="noopener">去原站试试</a><button type="button" class="danbooru-source-note__link danbooru-source-note__link--btn" id="danbooru-retry-live">重试实时接口</button></span>`;
    note.hidden = false;
    const retryBtn = note.querySelector('#danbooru-retry-live');
    if (retryBtn) retryBtn.addEventListener('click', retryDanbooruLive);
}

// 网络恢复时手动重试一次实时接口（快照仍留在内存里，失败也能秒回列表）
function retryDanbooruLive() {
    danbooruLiveState = 'unknown';
    loadDanbooruPage(1);
}

// 渲染图片网格
function renderPostGrid(posts) {
    const grid = document.getElementById('danbooru-grid');
    if (!grid) return;

    grid.innerHTML = '';
    danbooruPostIndex.clear();

    posts.forEach(post => {
        danbooruPostIndex.set(post.id, post);

        const item = document.createElement('div');
        item.className = 'danbooru-item';
        item.dataset.postId = post.id;

        const img = document.createElement('img');
        img.src = post.preview_file_url || post.file_url;
        img.alt = (post.tag_string_general || '').split(' ').slice(0, 8).join(' ');
        img.loading = 'lazy';
        img.decoding = 'async';
        img.referrerPolicy = 'no-referrer-when-downgrade';
        img.addEventListener('error', () => item.classList.add('danbooru-item--broken'));
        img.addEventListener('click', () => showPostDetailModal(post.id));

        item.appendChild(img);
        grid.appendChild(item);
    });
}

// 显示帖子详情弹窗
async function showPostDetailModal(postId) {
    const modal = document.getElementById('danbooru-detail-modal');
    const statusEl = document.getElementById('detail-status');
    const detailTagsEl = document.getElementById('detail-tags');
    const fullTagsEl = document.getElementById('full-tags-display');

    if (!modal) return;

    // 隐藏旧内容,避免闪烁
    detailTagsEl.style.display = 'none';
    fullTagsEl.style.display = 'none';

    // 重置已选词条
    selectedTagsSet.clear();
    updateSelectedTagsTextarea();

    // 先显示弹窗
    modal.style.display = 'block';
    statusEl.textContent = '加载详情中...';

    // 清空旧图片 + 回到「加载中」占位（原站样图常常要好几秒才回来）
    const detailImg = document.getElementById('detail-image');
    const detailMedia = document.getElementById('detail-media');
    const detailHint = document.getElementById('detail-media-hint');
    if (detailMedia) detailMedia.dataset.state = 'loading';
    if (detailHint) detailHint.textContent = '大图加载中…';
    detailImg.src = '';

    try {
        const cachedPost = danbooruResultMode === 'snapshot' ? danbooruPostIndex.get(postId) : null;
        const post = cachedPost || await getPostDetail(postId);

        // 大图片
        const bigSrc = post.large_file_url || post.file_url;
        if (detailMedia && bigSrc) {
            detailImg.onload = () => { detailMedia.dataset.state = 'ready'; };
            detailImg.onerror = () => {
                detailMedia.dataset.state = 'error';
                if (detailHint) detailHint.textContent = '大图加载失败，可以点「打开原链接」去原站看';
            };
        }
        detailImg.src = bigSrc;

        // 信息
        document.getElementById('detail-id').textContent = post.id;
        document.getElementById('detail-resolution').textContent = `${post.image_width}x${post.image_height}`;
        document.getElementById('detail-score').textContent = post.score ?? '—';
        document.getElementById('detail-favs').textContent = post.fav_count || (post._snapshot ? '—' : 0);

        // 标签分类(按顺序:画师、角色、版权、一般、元标签)
        const categories = [
            { name: '画师', tags: (post.tag_string_artist || '').split(' ').filter(t => t) },
            { name: '角色', tags: (post.tag_string_character || '').split(' ').filter(t => t) },
            { name: '版权', tags: (post.tag_string_copyright || '').split(' ').filter(t => t) },
            { name: '一般', tags: (post.tag_string_general || '').split(' ').filter(t => t) },
            { name: '元标签', tags: (post.tag_string_meta || '').split(' ').filter(t => t) }
        ];

        // 渲染词条
        let tagsHTML = '';
        for (const cat of categories) {
            if (cat.tags.length > 0) {
                tagsHTML += `
                    <div class="tag-category">
                        <strong>${cat.name} (${cat.tags.length}):</strong>
                        <div class="tag-list">
                            ${cat.tags.map(tag => `<span class="tag-item" data-tag="${tag}" onclick="toggleTag('${tag}')">${tag}</span>`).join('')}
                        </div>
                    </div>
                `;
            }
        }
        detailTagsEl.innerHTML = tagsHTML;
        detailTagsEl.style.display = 'block';

        // 完整标签显示
        const allTagsFlat = categories.flatMap(c => c.tags);
        fullTagsEl.textContent = allTagsFlat.join(', ');
        fullTagsEl.style.display = 'block';

        // 复制已选按钮
        document.getElementById('copy-selected-tags-btn').onclick = () => {
            const text = document.getElementById('selected-tags-textarea').value;
            if (text.trim()) {
                navigator.clipboard.writeText(text);
                showToast('已选词条已复制');
            } else {
                showToast('没有已选词条');
            }
        };

        // 清空按钮
        document.getElementById('clear-selected-tags-btn').onclick = () => {
            selectedTagsSet.clear();
            updateSelectedTagsTextarea();

            // 移除所有词条的选中状态
            document.querySelectorAll('.tag-item.selected').forEach(el => {
                el.classList.remove('selected');
            });
        };

        // 转翻译按钮
        document.getElementById('translate-selected-tags-btn').onclick = () => {
            const text = Array.from(selectedTagsSet).join(', ');
            if (!text.trim()) {
                showToast('没有已选词条');
                return;
            }

            // 切换到翻译页
            switchPage('translate');

            // 填充文本并自动翻译
            setTimeout(() => {
                const input = document.getElementById('translate-input');
                if (input) {
                    input.value = text;
                    doTranslate();
                }
            }, 300);
        };

        // 复制全标签按钮
        document.getElementById('copy-all-tags-btn').onclick = () => {
            const text = allTagsFlat.join(', ');
            navigator.clipboard.writeText(text);
            showToast('完整标签已复制');
        };

        // 原链接
        document.getElementById('open-danbooru-btn').onclick = () => {
            const url = post._snapshot
                ? `${DANBOORU_MIRROR}/index.php?page=post&s=view&id=${post.id}`
                : `${DANBOORU_ORIGIN}/posts/${post.id}`;
            window.open(url, '_blank');
        };

        statusEl.textContent = '';

    } catch (e) {
        console.error('加载详情失败:', e);
        statusEl.textContent = `加载失败:${e.message}`;
    }
}

// 切换词条(添加/移除)
function toggleTag(tag) {
    if (selectedTagsSet.has(tag)) {
        selectedTagsSet.delete(tag);
        const el = document.querySelector(`.tag-item[data-tag="${tag}"]`);
        if (el) el.classList.remove('selected');
    } else {
        selectedTagsSet.add(tag);
        const el = document.querySelector(`.tag-item[data-tag="${tag}"]`);
        if (el) el.classList.add('selected');
    }
    updateSelectedTagsTextarea();
}

// 更新已选词条文本框
function updateSelectedTagsTextarea() {
    const textarea = document.getElementById('selected-tags-textarea');
    if (textarea) {
        textarea.value = Array.from(selectedTagsSet).join(',');
    }
}
// 隐藏页链接点击(新标签页打开)
document.querySelectorAll('.hidden-link[data-url]').forEach(link => {
    link.addEventListener('click', () => {
        const url = link.dataset.url;
        window.open(url, '_blank');
    });
});

// 复制捏Ta登录代码按钮
const copyNietaLoginBtn = document.getElementById('copy-nieta-login-btn');
if (copyNietaLoginBtn) {
    copyNietaLoginBtn.addEventListener('click', async () => {
        // 获取当前登录用户的 token
        const currentToken = getToken() || '';
        
        let loginCode;
        if (currentToken) {
            // 已登录，填入当前 token
            loginCode = `const userInfo = {data:{token:'${currentToken}',expiresAt:31536000,refreshToken:'${currentToken}',refreshExpiresAt:31536000,isRegister:false,version:1}};\nlocalStorage.setItem('local-user-info', JSON.stringify(userInfo));\nlocation.reload();`;
            showToast('✅ 登录代码已复制(含当前token)');
        } else {
            // 未登录，用模板
            loginCode = `const userInfo = {data:{token:'你的TOKEN粘贴到这里',expiresAt:31536000,refreshToken:'你的TOKEN粘贴到这里',refreshExpiresAt:31536000,isRegister:false,version:1}};\nlocalStorage.setItem('local-user-info', JSON.stringify(userInfo));\nlocation.reload();`;
            showToast('ℹ️ 模板代码已复制(未登录)');
        }
        
        try {
            await navigator.clipboard.writeText(loginCode);
        } catch (err) {
            // 降级方案
            const textarea = document.createElement('textarea');
            textarea.value = loginCode;
            textarea.style.position = 'fixed';
            textarea.style.opacity = '0';
            document.body.appendChild(textarea);
            textarea.select();
            document.execCommand('copy');
            document.body.removeChild(textarea);
        }
    });
}

function closeDanbooruDetailModal() {
    const modal = document.getElementById('danbooru-detail-modal');
    if (modal) {
        modal.style.display = 'none';
    }
}

// 分页 UI 统一在日本段后面的 updateDanbooruPagination 里维护

// 加载指定页(严格分页,只显示当前页)
async function loadDanbooruPage(page) {
    if (page < 1) page = 1;

    const statusEl = document.getElementById('danbooru-status');
    if (statusEl) statusEl.textContent = '加载中…';

    // 1) 先试实时接口（网络允许时和以前完全一样）
    if (danbooruLiveState !== 'snapshot') {
        try {
            const posts = await searchDanbooruPosts(danbooruCurrentTags, page);
            danbooruLiveState = 'live';
            danbooruResultMode = 'live';

            if (posts.length === 0) {
                if (statusEl) statusEl.textContent = '';
                showToast('已经是最后一页了');
                return;
            }

            danbooruCurrentPage = page;
            renderPostGrid(posts);
            updateDanbooruPagination();
            if (statusEl) statusEl.textContent = '';
            danbooruSnapshotNote();
            return;
        } catch (e) {
            console.warn('D 站实时接口不可用，改用离线快照：', e);
            danbooruLiveState = 'snapshot';
        }
    }

    // 2) 实时接口被拦（Cloudflare 挑战 / 断网）时走同源快照，本地检索标签
    try {
        if (!danbooruSnapshotPosts && statusEl) {
            statusEl.textContent = '正在载入离线快照（首次约 1.4MB）…';
        }
        await loadDanbooruSnapshot();
        danbooruResultMode = 'snapshot';

        const matched = danbooruSnapshotSearch(danbooruCurrentTags);
        const capped = matched.slice(0, DANBOORU_MAX_POSTS);
        const start = (page - 1) * DANBOoru_POSTS_PER_PAGE;
        const slice = capped.slice(start, start + DANBOoru_POSTS_PER_PAGE);

        if (slice.length === 0) {
            if (statusEl) statusEl.textContent = '';
            if (page === 1) {
                renderPostGrid([]);
                danbooruCurrentPage = 1;
                updateDanbooruPagination();
                updateDanbooruEmptyState();
                danbooruSnapshotNote(matched.length);
                if (statusEl) statusEl.textContent = '离线快照里没有匹配的图，试试别的标签';
            } else {
                showToast('已经是最后一页了');
            }
            return;
        }

        danbooruCurrentPage = page;
        renderPostGrid(slice);
        updateDanbooruPagination();
        if (statusEl) statusEl.textContent = '';
        danbooruSnapshotNote(matched.length);
        updateDanbooruEmptyState();
    } catch (e) {
        console.error('加载失败:', e);
        if (statusEl) statusEl.textContent = `加载失败:${e.message}`;
    }
}

// 搜索
async function searchDanbooru() {
    const input = document.getElementById('danbooru-search-input');
    const tags = input.value.split(/[\s,]+/).filter(t => t);

    if (tags.length === 0) {
        showToast('请输入标签');
        return;
    }

    danbooruCurrentTags = tags;
    danbooruAllPosts = [];
    danbooruCurrentPage = 1;

    await loadDanbooruPage(1);
    updateDanbooruEmptyState();
}

// 上一页
function danbooruPrevPage() {
    if (danbooruCurrentPage > 1) {
        loadDanbooruPage(danbooruCurrentPage - 1);
    }
}

// 下一页
function danbooruNextPage() {
    if (danbooruAllPosts.length >= DANBOORU_MAX_POSTS) {
        showToast(`已加载 ${DANBOORU_MAX_POSTS} 张,达到上限`);
        return;
    }
    loadDanbooruPage(danbooruCurrentPage + 1);
}

// 跳页
function danbooruJumpToPage() {
    const input = document.getElementById('danbooru-page-input');
    const targetPage = parseInt(input.value);

    if (targetPage && targetPage > 0) {
        loadDanbooruPage(targetPage);
    }
}

// 清空
function clearDanbooruResults() {
    danbooruCurrentTags = [];
    danbooruAllPosts = [];
    danbooruCurrentPage = 1;

    const grid = document.getElementById('danbooru-grid');
    if (grid) grid.innerHTML = '';

    updateDanbooruPagination();
    updateDanbooruEmptyState();
}

// 初始化 Danbooru 探索
function setupDanbooruExplorer() {
    const searchBtn = document.getElementById('danbooru-search-btn');
    const prevBtn = document.getElementById('danbooru-prev-btn');
    const nextBtn = document.getElementById('danbooru-next-btn');
    const jumpBtn = document.getElementById('danbooru-jump-btn');
    const clearBtn = document.getElementById('danbooru-clear-btn');

    if (searchBtn) searchBtn.addEventListener('click', searchDanbooru);
    if (prevBtn) prevBtn.addEventListener('click', danbooruPrevPage);
    if (nextBtn) nextBtn.addEventListener('click', danbooruNextPage);
    if (jumpBtn) jumpBtn.addEventListener('click', danbooruJumpToPage);
    if (clearBtn) clearBtn.addEventListener('click', clearDanbooruResults);

    // 回车搜索
    const input = document.getElementById('danbooru-search-input');
    if (input) {
        input.addEventListener('keypress', (e) => {
            if (e.key === 'Enter') searchDanbooru();
        });
    }

    // 快速标签点击
    document.querySelectorAll('.quick-tag').forEach(btn => {
        btn.addEventListener('click', () => {
            const tag = btn.dataset.tag;
            const input = document.getElementById('danbooru-search-input');
            if (input) {
                input.value = tag;
            }
            searchDanbooru();
        });
    });

    // 初始化时显示空状态
    updateDanbooruEmptyState();

    // 初始化分页 UI
    updateDanbooruPagination();
}

// 更新分页 UI(生成页码按钮)
function updateDanbooruPagination() {
    const numbersContainer = document.getElementById('danbooru-page-numbers');
    const prevBtn = document.getElementById('danbooru-prev-btn');
    const nextBtn = document.getElementById('danbooru-next-btn');

    // 页码文字 / 输入框 / 总数（原先只在被覆盖的旧版函数里更新，页面实际不刷新）
    const pageEl = document.getElementById('danbooru-current-page');
    const inputEl = document.getElementById('danbooru-page-input');
    const countEl = document.getElementById('danbooru-post-count');
    if (pageEl) pageEl.textContent = danbooruCurrentPage;
    if (inputEl) inputEl.value = danbooruCurrentPage;
    if (countEl) {
        const total = danbooruResultMode === 'snapshot' ? danbooruSnapshotSearch(danbooruCurrentTags).length : 0;
        countEl.textContent = total
            ? `第 ${danbooruCurrentPage} 页 · 共 ${Math.min(total, DANBOORU_MAX_POSTS)} 张`
            : `第 ${danbooruCurrentPage} 页`;
    }

    if (!numbersContainer) return;

    numbersContainer.innerHTML = '';

    // 生成页码按钮(最多显示 5 个)
    const maxVisible = 5;
    let startPage = Math.max(1, danbooruCurrentPage - Math.floor(maxVisible / 2));
    let endPage = Math.min(startPage + maxVisible - 1, 100); // 假设最多 100 页

    if (endPage - startPage < maxVisible - 1) {
        startPage = Math.max(1, endPage - maxVisible + 1);
    }

    for (let i = startPage; i <= endPage; i++) {
        const btn = document.createElement('button');
        btn.className = `pagination-btn${i === danbooruCurrentPage ? ' active' : ''}`;
        btn.textContent = i;
        btn.addEventListener('click', () => {
            loadDanbooruPage(i);
        });
        numbersContainer.appendChild(btn);
    }

    // 更新上一页/下一页按钮状态
    if (prevBtn) {
        prevBtn.disabled = danbooruCurrentPage <= 1;
    }
    if (nextBtn) {
        // 这里可以添加更多逻辑判断是否还有下一页
    }
}

// 更新空状态显示
function updateDanbooruEmptyState() {
    const emptyState = document.getElementById('danbooru-empty-state');
    const grid = document.getElementById('danbooru-grid');
    const status = document.getElementById('danbooru-status');

    if (!emptyState || !grid) return;

    // 网格空着就露出空状态（首屏没搜索、或搜了半天没有结果）
    if (grid.children.length === 0) {
        emptyState.classList.add('show');
        if (status && danbooruCurrentTags.length === 0) status.textContent = '';
    } else {
        emptyState.classList.remove('show');
    }
}

// ============ 翻译功能 ============

// 翻译文本(根据用户选择使用 API)
async function translateText(text, from, to) {
    if (!text || !text.trim()) {
        return '';
    }

    // 根据用户选择决定使用哪个 API
    if (translateApiChoice === 'google') {
        return await translateWithGoogle(text, from, to);
    } else if (translateApiChoice === 'mymemory') {
        return await translateWithMyMemory(text, from, to);
    } else {
        // 自动:Google → MyMemory
        try {
            return await translateWithGoogle(text, from, to);
        } catch (e) {
            console.log('Google 失败,切换到 MyMemory:', e.message);
            return await translateWithMyMemory(text, from, to);
        }
    }
}

// Google Translate
async function translateWithGoogle(text, from, to) {
    const sourceLang = from === 'auto' ? 'auto' : from;
    const url = `https://translate.googleapis.com/translate_a/t?client=gtx&sl=${sourceLang}&tl=${to}&q=${encodeURIComponent(text)}`;

    console.log('翻译请求 (Google):', url);

    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 5000);

    try {
        const response = await fetch(url, {
            signal: controller.signal,
            headers: { 'Accept': 'application/json' }
        });

        clearTimeout(timeoutId);

        if (!response.ok) {
            throw new Error(`HTTP ${response.status}`);
        }

        const data = await response.json();
        console.log('Google 翻译响应:', data);

        if (Array.isArray(data) && data.length > 0) {
            const result = Array.isArray(data[0]) ? data[0][0] : data[0];
            if (result) return result;
        }

        throw new Error('Google 翻译结果为空');
    } catch (e) {
        clearTimeout(timeoutId);
        throw e;
    }
}

// MyMemory
async function translateWithMyMemory(text, from, to) {
    const sourceLang = from === 'auto' ? 'autodetect' : from;
    const url = `https://api.mymemory.translated.net/get?q=${encodeURIComponent(text)}&langpair=${sourceLang}|${to}`;

    console.log('翻译请求 (MyMemory):', url);

    const response = await fetch(url, { timeout: 5000 });
    const data = await response.json();

    console.log('MyMemory 翻译响应:', data);

    if (data.responseStatus === 200 && data.responseData) {
        return data.responseData.translatedText || '';
    }

    throw new Error(data.responseDetails || 'MyMemory 翻译失败');
}

// 执行翻译
async function doTranslate() {
    const input = document.getElementById('translate-input');
    const output = document.getElementById('translate-output');
    const status = document.getElementById('translate-status');
    const fromLang = document.getElementById('translate-from').value;
    const toLang = document.getElementById('translate-to').value;

    if (!input || !output || !status) return;

    const text = input.value.trim();
    if (!text) {
        status.textContent = '请输入要翻译的内容';
        status.style.color = '#ff3b30';
        return;
    }

    // 检查文本长度
    if (text.length > 1000) {
        status.textContent = `文本过长(${text.length} 字),建议分批翻译(每批<500 字)`;
        status.style.color = '#ff9500';
        return;
    }

    status.textContent = '翻译中...';
    status.style.color = '#86868b';
    output.value = '';

    try {
        const result = await translateText(text, fromLang, toLang);
        output.value = result;

        // 检查是否返回原文(可能是未翻译)
        if (result === text || !result) {
            status.textContent = '翻译完成(API 返回原文,可能无对应翻译)';
            status.style.color = '#ff9500';
        } else {
            status.textContent = '翻译完成 ✓';
            status.style.color = '#34c759';
        }

        // 记录使用的 API(调试用)
        console.log('最终翻译结果:', result);
    } catch (e) {
        status.textContent = `翻译失败:${e.message}`;
        status.style.color = '#ff3b30';
        console.error('翻译错误:', e);
    }

    // 显示 API 使用提示(仅调试)
    console.log('翻译完成,检查控制台日志了解使用的 API');
}

// 复制翻译结果
function copyTranslateResult() {
    const output = document.getElementById('translate-output');
    const status = document.getElementById('translate-status');

    if (!output || !status) return;

    const text = output.value.trim();
    if (!text) {
        status.textContent = '没有可复制的内容';
        return;
    }

    navigator.clipboard.writeText(text);
    status.textContent = '已复制到剪贴板';
}

// 翻译页原始文本缓存(用于易译转化还原)
let translateOriginalText = null;

// 翻译 API 选择:'auto' | 'google' | 'mymemory'
let translateApiChoice = 'auto';

// 初始化翻译功能
function setupTranslate() {
    const translateBtn = document.getElementById('translate-btn');
    const copyBtn = document.getElementById('translate-copy-btn');
    const formatBtn = document.getElementById('translate-format-btn');
    const apiBtn = document.getElementById('translate-api-btn');
    const swapBtn = document.getElementById('translate-swap-btn');
    const fromSelect = document.getElementById('translate-from');
    const toSelect = document.getElementById('translate-to');
    const input = document.getElementById('translate-input');

    if (translateBtn) translateBtn.addEventListener('click', doTranslate);
    if (copyBtn) copyBtn.addEventListener('click', copyTranslateResult);

    // API 切换按钮
    if (apiBtn) {
        apiBtn.addEventListener('click', () => {
            // 循环切换:auto → google → mymemory → auto
            if (translateApiChoice === 'auto') {
                translateApiChoice = 'google';
                apiBtn.textContent = 'API: Google';
            } else if (translateApiChoice === 'google') {
                translateApiChoice = 'mymemory';
                apiBtn.textContent = 'API: MyMemory';
            } else {
                translateApiChoice = 'auto';
                apiBtn.textContent = 'API: 自动';
            }
            apiBtn.classList.add('btn-primary');
            setTimeout(() => apiBtn.classList.remove('btn-primary'), 300);
        });
    }

    // 易译转化按钮
    if (formatBtn && input) {
        formatBtn.addEventListener('click', () => {
            if (translateOriginalText === null) {
                // 保存原始文本,转换为易译格式
                translateOriginalText = input.value;
                input.value = translateOriginalText
                    .replace(/_/g, ' ')
                    .replace(/,/g, ',')
                    .toLowerCase();
                formatBtn.textContent = '还原格式';
                formatBtn.classList.add('btn-primary');
            } else {
                // 还原原始文本
                input.value = translateOriginalText;
                translateOriginalText = null;
                formatBtn.textContent = '易译转化';
                formatBtn.classList.remove('btn-primary');
            }
        });

        // 输入框内容变化时重置缓存
        input.addEventListener('input', () => {
            translateOriginalText = null;
            formatBtn.textContent = '易译转化';
            formatBtn.classList.remove('btn-primary');
        });
    }

    // 交换语言
    if (swapBtn && fromSelect && toSelect) {
        swapBtn.addEventListener('click', () => {
            // 自动识别时不能交换
            if (fromSelect.value === 'auto') return;

            const temp = fromSelect.value;
            fromSelect.value = toSelect.value;
            toSelect.value = temp;

            updateSwapButton();
        });

        // 监听语言选择变化,更新按钮状态
        fromSelect.addEventListener('change', updateSwapButton);
    }

    function updateSwapButton() {
        if (swapBtn) {
            swapBtn.disabled = (fromSelect.value === 'auto');
        }
    }

    // 初始化按钮状态
    updateSwapButton();

    // Ctrl+Enter 快捷翻译
    if (input) {
        input.addEventListener('keydown', (e) => {
            if (e.ctrlKey && e.key === 'Enter') {
                doTranslate();
            }
        });
    }
}

// ============ 历史标签 ============

const TAG_HISTORY_KEY = 'neta_tag_history';
const MAX_VISIBLE_TAGS = 30;
let tagHistoryFolded = true;

function saveTagToHistory(tagName) {
    const history = loadTagHistory();
    // 去重:已存在的先删掉,新的放最前面
    const filtered = history.filter(t => t !== tagName);
    filtered.unshift(tagName);
    // 最多保存 100 个
    const limited = filtered.slice(0, 100);
    localStorage.setItem(TAG_HISTORY_KEY, JSON.stringify(limited));
}

function loadTagHistory() {
    try {
        const data = localStorage.getItem(TAG_HISTORY_KEY);
        return data ? JSON.parse(data) : [];
    } catch (e) {
        return [];
    }
}

function renderTagHistory() {
    const container = document.getElementById('tag-history');
    const toggleBtn = document.getElementById('toggle-history-btn');
    if (!container) return;

    const history = loadTagHistory();
    if (history.length === 0) {
        container.innerHTML = '<span style="color: #999; font-size: 14px;">暂无历史标签</span>';
        if (toggleBtn) toggleBtn.style.display = 'none';
        return;
    }

    const displayTags = tagHistoryFolded ? history.slice(0, MAX_VISIBLE_TAGS) : history;

    container.innerHTML = displayTags.map(tag => `
        <button class="quick-tag" data-tag="${tag}">${tag}</button>
    `).join('');

    // 绑定点击事件
    container.querySelectorAll('.quick-tag').forEach(btn => {
        btn.addEventListener('click', () => {
            const tag = btn.getAttribute('data-tag');
            addTagManual(tag);
        });
    });

    // 显示/隐藏展开按钮
    if (toggleBtn) {
        if (history.length > MAX_VISIBLE_TAGS) {
            toggleBtn.style.display = 'block';
            toggleBtn.textContent = tagHistoryFolded
                ? `展开更多 (${history.length - MAX_VISIBLE_TAGS})`
                : '收起';
        } else {
            toggleBtn.style.display = 'none';
        }
    }
}

function toggleTagHistoryFold() {
    tagHistoryFolded = !tagHistoryFolded;
    renderTagHistory();
}

// ============ 点赞记录 ============

function getLikeRecordsKey() {
    if (userProfile && userProfile.uuid) {
        return 'neta_like_records_' + userProfile.uuid;
    }
    return 'neta_like_records';
}

let likeRecordStartTime = null;
let likeRecordStartCount = 0;
let likeNavClickCount = 0;
let likeNavClickTimeout = null;

function saveLikeRecord(record) {
    const records = loadLikeRecords();
    records.unshift(record);
    // 最多保存 50 条
    const limited = records.slice(0, 50);
    localStorage.setItem(getLikeRecordsKey(), JSON.stringify(limited));
}

function loadLikeRecords() {
    try {
        const data = localStorage.getItem(getLikeRecordsKey());
        return data ? JSON.parse(data) : [];
    } catch (e) {
        return [];
    }
}

function renderLikeRecords() {
    const container = document.getElementById('like-records');
    if (!container) return;

    const records = loadLikeRecords();
    if (records.length === 0) {
        container.innerHTML = '<div style="color: #999; font-size: 14px;">暂无点赞记录</div>';
        return;
    }

    container.innerHTML = records.map(record => {
        const startTime = new Date(record.startTime).toLocaleString('zh-CN');
        const duration = formatDuration(record.duration);
        return `
            <div style="margin-bottom: 6px; font-size: 13px; line-height: 1.6;">
                <span style="color: #666;">[${startTime}]</span>
                运行 ${duration},点赞 <strong>${record.count}</strong> 个
            </div>
        `;
    }).join('');
}

function formatDuration(ms) {
    const seconds = Math.floor(ms / 1000);
    const minutes = Math.floor(seconds / 60);
    const hours = Math.floor(minutes / 60);

    if (hours > 0) {
        return `${hours}小时${minutes % 60}分${seconds % 60}秒`;
    } else if (minutes > 0) {
        return `${minutes}分${seconds % 60}秒`;
    } else {
        return `${seconds}秒`;
    }
}

function showLikeRecords() {
    const card = document.getElementById('like-records-card');
    if (card) {
        card.style.display = 'block';
        renderLikeRecords();
    }
}

function hideLikeRecords() {
    const card = document.getElementById('like-records-card');
    if (card) {
        card.style.display = 'none';
    }
}

// ============ Minecraft 像素画生成器 ============

// Minecraft 方块颜色表(平均RGB值)
const minecraftBlocks = [
    { name: '白色羊毛', color: [233, 236, 236] },
    { name: '橙色羊毛', color: [234, 153, 39] },
    { name: '品红色羊毛', color: [199, 78, 189] },
    { name: '浅蓝色羊毛', color: [58, 179, 218] },
    { name: '黄色羊毛', color: [248, 198, 39] },
    { name: '黄绿色羊毛', color: [127, 194, 41] },
    { name: '粉色羊毛', color: [243, 139, 170] },
    { name: '灰色羊毛', color: [71, 79, 82] },
    { name: '浅灰色羊毛', color: [156, 157, 151] },
    { name: '青色羊毛', color: [38, 113, 145] },
    { name: '紫色羊毛', color: [126, 61, 191] },
    { name: '蓝色羊毛', color: [60, 68, 170] },
    { name: '棕色羊毛', color: [114, 71, 40] },
    { name: '绿色羊毛', color: [84, 109, 27] },
    { name: '红色羊毛', color: [161, 39, 34] },
    { name: '黑色羊毛', color: [29, 27, 27] },
    { name: '白色混凝土', color: [210, 210, 210] },
    { name: '橙色混凝土', color: [225, 130, 30] },
    { name: '品红色混凝土', color: [180, 70, 170] },
    { name: '浅蓝色混凝土', color: [50, 150, 200] },
    { name: '黄色混凝土', color: [240, 180, 30] },
    { name: '黄绿色混凝土', color: [100, 170, 30] },
    { name: '粉色混凝土', color: [230, 120, 150] },
    { name: '灰色混凝土', color: [60, 60, 60] },
    { name: '浅灰色混凝土', color: [130, 130, 125] },
    { name: '青色混凝土', color: [30, 100, 130] },
    { name: '紫色混凝土', color: [100, 50, 160] },
    { name: '蓝色混凝土', color: [40, 50, 140] },
    { name: '棕色混凝土', color: [90, 60, 30] },
    { name: '绿色混凝土', color: [70, 90, 20] },
    { name: '红色混凝土', color: [140, 30, 30] },
    { name: '黑色混凝土', color: [10, 10, 10] },
    { name: '白色陶瓦', color: [210, 195, 185] },
    { name: '橙色陶瓦', color: [170, 90, 50] },
    { name: '品红色陶瓦', color: [150, 75, 95] },
    { name: '浅蓝色陶瓦', color: [115, 130, 150] },
    { name: '黄色陶瓦', color: [190, 150, 70] },
    { name: '黄绿色陶瓦', color: [95, 110, 55] },
    { name: '粉色陶瓦', color: [170, 100, 110] },
    { name: '灰色陶瓦', color: [65, 60, 60] },
    { name: '浅灰色陶瓦', color: [135, 115, 105] },
    { name: '青色陶瓦', color: [60, 85, 95] },
    { name: '紫色陶瓦', color: [110, 70, 90] },
    { name: '蓝色陶瓦', color: [65, 65, 95] },
    { name: '棕色陶瓦', color: [100, 65, 50] },
    { name: '绿色陶瓦', color: [80, 90, 50] },
    { name: '红色陶瓦', color: [145, 60, 50] },
    { name: '黑色陶瓦', color: [40, 30, 25] },
    { name: '石头', color: [139, 139, 139] },
    { name: '紫颂块', color: [170, 130, 190] },
    { name: '紫珀块', color: [150, 100, 170] },
    { name: '海晶灯', color: [80, 200, 220] },
    { name: '骨块', color: [230, 226, 210] },
    { name: '铁块', color: [192, 192, 192] },
    { name: '黑曜石', color: [20, 13, 34] },
    { name: '雪块', color: [250, 250, 255] },
    { name: '末地石', color: [240, 229, 160] },
    { name: '岩浆块', color: [200, 80, 30] },
    { name: '钻石块', color: [92, 219, 213] },
    { name: '金块', color: [255, 215, 0] },
    { name: '红石块', color: [176, 0, 0] },
    { name: '绿宝石块', color: [23, 221, 98] },
    { name: '青金石块', color: [30, 50, 120] },
    { name: '木板', color: [160, 114, 76] },
    { name: '圆石', color: [119, 119, 119] },
    { name: '砂岩', color: [220, 182, 133] },
    { name: '草方块', color: [93, 155, 59] },
    { name: '泥土', color: [139, 90, 43] },
    { name: '南瓜', color: [232, 160, 48] },
    { name: '下界岩', color: [112, 32, 32] },
    { name: '浮冰', color: [170, 210, 240] },
    { name: '蓝冰', color: [120, 180, 230] },
    { name: '冰块', color: [200, 230, 250] },
    { name: '紫水晶块', color: [150, 100, 200] },
    { name: '棱镜砖', color: [180, 200, 190] },
    { name: '浅粉色混凝土', color: [240, 180, 200] },
    { name: '深粉色混凝土', color: [200, 80, 120] },
    { name: '樱花木板', color: [210, 170, 170] },
    { name: '樱花树叶', color: [220, 160, 190] },
    { name: '末地烛', color: [220, 210, 230] },
    { name: '紫水晶簇', color: [140, 80, 180] },
    { name: '铜块', color: [180, 110, 70] },
    { name: '石英块', color: [240, 235, 225] },
    { name: '红砖', color: [150, 70, 50] },
    { name: '海晶石', color: [70, 130, 130] },
    { name: '史莱姆块', color: [100, 200, 80] },
    { name: '蜂蜜块', color: [230, 170, 50] },
    { name: '西瓜', color: [90, 150, 60] },
    { name: '锈蚀铜块', color: [80, 130, 110] },
    { name: '涂蜡铜块', color: [190, 120, 80] },
    { name: '暗棱镜砖', color: [80, 100, 90] },
    { name: '海晶石砖', color: [60, 110, 110] },
    { name: '暗海晶石', color: [40, 70, 70] },
    { name: '深板岩', color: [70, 70, 80] },
    { name: '凝灰岩', color: [100, 100, 105] },
    { name: '方解石', color: [235, 230, 220] },
    { name: '滴水石块', color: [150, 140, 130] },
];

// 像素画状态
let pixelOriginalImage = null;
let pixelResultData = null;
let pixelBlockMap = null; // 二维数组,保存每个像素对应的方块名称 [y][x] => blockName
let highlightedBlock = null; // 当前高亮的方块名称(同色全部红框)
let selectedPixel = null; // 当前选中的具体像素 {x, y}(RGB动态变色框)

// 红均值颜色距离算法(更符合人眼感知)
function colorDistanceRedmean(c1, c2) {
    const rMean = (c1[0] + c2[0]) / 2;
    const dr = c1[0] - c2[0];
    const dg = c1[1] - c2[1];
    const db = c1[2] - c2[2];
    return Math.sqrt(
        (2 + rMean / 256) * dr * dr +
        4 * dg * dg +
        (2 + (255 - rMean) / 256) * db * db
    );
}

// ========== CIE Lab 颜色空间转换 ==========

// RGB转XYZ
function rgbToXyz(r, g, b) {
    r = r / 255;
    g = g / 255;
    b = b / 255;

    r = r > 0.04045 ? Math.pow((r + 0.055) / 1.055, 2.4) : r / 12.92;
    g = g > 0.04045 ? Math.pow((g + 0.055) / 1.055, 2.4) : g / 12.92;
    b = b > 0.04045 ? Math.pow((b + 0.055) / 1.055, 2.4) : b / 12.92;

    r *= 100;
    g *= 100;
    b *= 100;

    return [
        r * 0.4124 + g * 0.3576 + b * 0.1805,
        r * 0.2126 + g * 0.7152 + b * 0.0722,
        r * 0.0193 + g * 0.1192 + b * 0.9505
    ];
}

// XYZ转Lab
function xyzToLab(x, y, z) {
    const xn = 95.047;
    const yn = 100.000;
    const zn = 108.883;

    x = x / xn;
    y = y / yn;
    z = z / zn;

    x = x > 0.008856 ? Math.pow(x, 1/3) : (7.787 * x) + (16 / 116);
    y = y > 0.008856 ? Math.pow(y, 1/3) : (7.787 * y) + (16 / 116);
    z = z > 0.008856 ? Math.pow(z, 1/3) : (7.787 * z) + (16 / 116);

    return [
        (116 * y) - 16,
        500 * (x - y),
        200 * (y - z)
    ];
}

// RGB转Lab
function rgbToLab(r, g, b) {
    const xyz = rgbToXyz(r, g, b);
    return xyzToLab(xyz[0], xyz[1], xyz[2]);
}

// CIEDE2000色差公式
function colorDistanceCIEDE2000(c1, c2) {
    const lab1 = rgbToLab(c1[0], c1[1], c1[2]);
    const lab2 = rgbToLab(c2[0], c2[1], c2[2]);

    const L1 = lab1[0], a1 = lab1[1], b1 = lab1[2];
    const L2 = lab2[0], a2 = lab2[1], b2 = lab2[2];

    const C1 = Math.sqrt(a1 * a1 + b1 * b1);
    const C2 = Math.sqrt(a2 * a2 + b2 * b2);
    const Cb = (C1 + C2) / 2;

    const G = 0.5 * (1 - Math.sqrt(Math.pow(Cb, 7) / (Math.pow(Cb, 7) + Math.pow(25, 7))));
    const a1p = a1 * (1 + G);
    const a2p = a2 * (1 + G);

    const C1p = Math.sqrt(a1p * a1p + b1 * b1);
    const C2p = Math.sqrt(a2p * a2p + b2 * b2);

    let h1p = Math.atan2(b1, a1p);
    if (h1p < 0) h1p += 2 * Math.PI;
    let h2p = Math.atan2(b2, a2p);
    if (h2p < 0) h2p += 2 * Math.PI;

    const dLp = L2 - L1;
    const dCp = C2p - C1p;

    let dhp = 0;
    if (C1p * C2p !== 0) {
        dhp = h2p - h1p;
        if (Math.abs(dhp) > Math.PI) {
            if (dhp > Math.PI) dhp -= 2 * Math.PI;
            else dhp += 2 * Math.PI;
        }
    }

    const dHp = 2 * Math.sqrt(C1p * C2p) * Math.sin(dhp / 2);

    const Lp = (L1 + L2) / 2;
    const Cp = (C1p + C2p) / 2;

    let hp = 0;
    if (C1p * C2p !== 0) {
        hp = (h1p + h2p) / 2;
        if (Math.abs(h1p - h2p) > Math.PI) {
            if (h1p + h2p < 2 * Math.PI) hp += Math.PI;
            else hp -= Math.PI;
        }
    }

    const T = 1 - 0.17 * Math.cos(hp - Math.PI/6) + 0.24 * Math.cos(2 * hp) + 0.32 * Math.cos(3 * hp + Math.PI/30) - 0.2 * Math.cos(4 * hp - 63 * Math.PI/180);

    const dTheta = 30 * Math.PI / 180 * Math.exp(-Math.pow((hp - 275 * Math.PI / 180) / (25 * Math.PI / 180), 2));
    const RC = 2 * Math.sqrt(Math.pow(Cp, 7) / (Math.pow(Cp, 7) + Math.pow(25, 7)));

    const SL = 1 + (0.015 * Math.pow(Lp - 50, 2)) / Math.sqrt(20 + Math.pow(Lp - 50, 2));
    const SC = 1 + 0.045 * Cp;
    const SH = 1 + 0.015 * Cp * T;

    const RT = -Math.sin(2 * dTheta) * RC;

    return Math.sqrt(
        Math.pow(dLp / SL, 2) +
        Math.pow(dCp / SC, 2) +
        Math.pow(dHp / SH, 2) +
        RT * (dCp / SC) * (dHp / SH)
    );
}

// 通用颜色距离函数
function colorDistance(c1, c2, algorithm = 'redmean') {
    if (algorithm === 'ciede2000') {
        return colorDistanceCIEDE2000(c1, c2);
    }
    return colorDistanceRedmean(c1, c2);
}

// ========== Sobel 边缘检测 ==========

// Sobel 边缘检测
function computeSobelEdgeMap(pixels, width, height) {
    // pixels 是 Float32Array,每 3 个值代表一个像素的 RGB
    const edgeMap = new Float32Array(width * height);

    for (let y = 1; y < height - 1; y++) {
        for (let x = 1; x < width - 1; x++) {
            const idx = (y * width + x) * 3;

            // Sobel 算子:水平梯度 Gx 和垂直梯度 Gy
            // 使用亮度值计算边缘
            const getLum = (px, py) => {
                const i = (py * width + px) * 3;
                return 0.299 * pixels[i] + 0.587 * pixels[i + 1] + 0.114 * pixels[i + 2];
            };

            const gx = -getLum(x - 1, y - 1) - 2 * getLum(x - 1, y) - getLum(x - 1, y + 1)
                     + getLum(x + 1, y - 1) + 2 * getLum(x + 1, y) + getLum(x + 1, y + 1);
            const gy = -getLum(x - 1, y - 1) - 2 * getLum(x, y - 1) - getLum(x + 1, y - 1)
                     + getLum(x - 1, y + 1) + 2 * getLum(x, y + 1) + getLum(x + 1, y + 1);

            edgeMap[y * width + x] = Math.sqrt(gx * gx + gy * gy);
        }
    }

    // 归一化到 0-1
    let maxEdge = 0;
    for (let i = 0; i < edgeMap.length; i++) {
        if (edgeMap[i] > maxEdge) maxEdge = edgeMap[i];
    }
    if (maxEdge > 0) {
        for (let i = 0; i < edgeMap.length; i++) {
            edgeMap[i] /= maxEdge;
        }
    }

    return edgeMap;
}

// ========== 抖动算法 ==========

// Bayer抖动矩阵(4x4)
const bayerMatrix4 = [
    [ 0,  8,  2, 10],
    [12,  4, 14,  6],
    [ 3, 11,  1,  9],
    [15,  7, 13,  5]
];

// 应用Bayer有序抖动
function applyBayerDither(pixels, width, height, amount = 0.5) {
    const result = new Float32Array(width * height * 3);
    const threshold = amount * 255 / 16;

    for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
            const i = (y * width + x) * 3;
            const bayer = bayerMatrix4[y % 4][x % 4];
            const offset = (bayer - 8) * threshold;

            result[i] = Math.max(0, Math.min(255, pixels[i] + offset));
            result[i + 1] = Math.max(0, Math.min(255, pixels[i + 1] + offset));
            result[i + 2] = Math.max(0, Math.min(255, pixels[i + 2] + offset));
        }
    }

    return result;
}

// 应用Floyd-Steinberg误差扩散抖动(带边缘保护)
function applyFloydSteinbergDitherWithEdgeProtection(pixels, width, height, blocks, colorAlgorithm, edgeMap, edgeThreshold) {
    // 创建误差缓冲区
    const errors = new Float32Array(width * height * 3);

    // 复制原始像素
    const result = new Float32Array(pixels.length);
    for (let i = 0; i < pixels.length; i++) {
        result[i] = pixels[i];
    }

    for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
            const i = (y * width + x) * 3;
            const edgeVal = edgeMap ? edgeMap[y * width + x] : 0;

            // 如果边缘强度超过阈值,跳过抖动,使用原始颜色
            if (edgeVal > (1 - edgeThreshold)) {
                continue;
            }

            // 加上累积的误差
            let r = result[i] + errors[i];
            let g = result[i + 1] + errors[i + 1];
            let b = result[i + 2] + errors[i + 2];

            // 限制范围
            r = Math.max(0, Math.min(255, r));
            g = Math.max(0, Math.min(255, g));
            b = Math.max(0, Math.min(255, b));

            // 找到最接近的方块颜色
            let closestBlock = null;
            let minDist = Infinity;

            for (const block of blocks) {
                const blockColor = block.color;
                const dist = colorDistance([r, g, b], blockColor, colorAlgorithm);
                if (dist < minDist) {
                    minDist = dist;
                    closestBlock = blockColor;
                }
            }

            if (closestBlock) {
                // 计算误差
                const errR = r - closestBlock[0];
                const errG = g - closestBlock[1];
                const errB = b - closestBlock[2];

                // 将误差扩散到周围像素(仅扩散到非边缘像素)
                const spreadError = (nx, ny, weight) => {
                    if (nx >= 0 && nx < width && ny >= 0 && ny < height) {
                        const neighborEdge = edgeMap ? edgeMap[ny * width + nx] : 0;
                        if (neighborEdge <= (1 - edgeThreshold)) {
                            const nIdx = (ny * width + nx) * 3;
                            errors[nIdx] += errR * weight;
                            errors[nIdx + 1] += errG * weight;
                            errors[nIdx + 2] += errB * weight;
                        }
                    }
                };

                spreadError(x + 1, y, 7 / 16);
                spreadError(x - 1, y + 1, 3 / 16);
                spreadError(x, y + 1, 5 / 16);
                spreadError(x + 1, y + 1, 1 / 16);

                // 保存量化后的颜色
                result[i] = closestBlock[0];
                result[i + 1] = closestBlock[1];
                result[i + 2] = closestBlock[2];
            }
        }
    }

    return result;
}

// 应用Floyd-Steinberg误差扩散抖动
function applyFloydSteinbergDither(pixels, width, height, blocks, colorAlgorithm) {
    // 创建误差缓冲区
    const errors = new Float32Array(width * height * 3);

    // 复制原始像素
    const result = new Float32Array(pixels.length);
    for (let i = 0; i < pixels.length; i++) {
        result[i] = pixels[i];
    }

    for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
            const i = (y * width + x) * 3;

            // 加上累积的误差
            let r = result[i] + errors[i];
            let g = result[i + 1] + errors[i + 1];
            let b = result[i + 2] + errors[i + 2];

            // 限制范围
            r = Math.max(0, Math.min(255, r));
            g = Math.max(0, Math.min(255, g));
            b = Math.max(0, Math.min(255, b));

            // 找到最接近的方块颜色
            let closestBlock = null;
            let minDist = Infinity;

            for (const block of blocks) {
                const blockColor = block.color;
                const dist = colorDistance([r, g, b], blockColor, colorAlgorithm);
                if (dist < minDist) {
                    minDist = dist;
                    closestBlock = blockColor;
                }
            }

            if (closestBlock) {
                // 计算误差
                const errR = r - closestBlock[0];
                const errG = g - closestBlock[1];
                const errB = b - closestBlock[2];

                // 将误差扩散到周围像素
                // 右
                if (x + 1 < width) {
                    const rightIdx = (y * width + x + 1) * 3;
                    errors[rightIdx] += errR * 7 / 16;
                    errors[rightIdx + 1] += errG * 7 / 16;
                    errors[rightIdx + 2] += errB * 7 / 16;
                }
                // 左下
                if (x > 0 && y + 1 < height) {
                    const blIdx = ((y + 1) * width + x - 1) * 3;
                    errors[blIdx] += errR * 3 / 16;
                    errors[blIdx + 1] += errG * 3 / 16;
                    errors[blIdx + 2] += errB * 3 / 16;
                }
                // 正下
                if (y + 1 < height) {
                    const downIdx = ((y + 1) * width + x) * 3;
                    errors[downIdx] += errR * 5 / 16;
                    errors[downIdx + 1] += errG * 5 / 16;
                    errors[downIdx + 2] += errB * 5 / 16;
                }
                // 右下
                if (x + 1 < width && y + 1 < height) {
                    const brIdx = ((y + 1) * width + x + 1) * 3;
                    errors[brIdx] += errR * 1 / 16;
                    errors[brIdx + 1] += errG * 1 / 16;
                    errors[brIdx + 2] += errB * 1 / 16;
                }

                // 保存量化后的颜色
                result[i] = closestBlock[0];
                result[i + 1] = closestBlock[1];
                result[i + 2] = closestBlock[2];
            }
        }
    }

    return result;
}

// 找到最接近的方块
function findClosestBlock(r, g, b, blocks = minecraftBlocks, algorithm = 'redmean') {
    let minDist = Infinity;
    let closest = null;
    for (const block of blocks) {
        const dist = colorDistance([r, g, b], block.color, algorithm);
        if (dist < minDist) {
            minDist = dist;
            closest = block;
        }
    }
    return closest;
}

// 根据色彩区分度精简方块表
function getReducedBlocks(discrimination) {
    if (discrimination >= 100) {
        return minecraftBlocks;
    }

    const targetCount = Math.max(2, Math.floor(minecraftBlocks.length * discrimination / 100));
    let result = minecraftBlocks.map(b => ({ ...b }));

    while (result.length > targetCount) {
        let minDist = Infinity;
        let minPair = [0, 1];

        for (let i = 0; i < result.length; i++) {
            for (let j = i + 1; j < result.length; j++) {
                const dist = colorDistanceRedmean(result[i].color, result[j].color);
                if (dist < minDist) {
                    minDist = dist;
                    minPair = [i, j];
                }
            }
        }

        result.splice(minPair[1], 1);
    }

    return result;
}

// 计算目标尺寸
function calculateTargetSize(originalWidth, originalHeight) {
    const mode = document.getElementById('pixel-size-mode').value;
    const keepRatio = document.getElementById('pixel-keep-ratio').checked;
    let targetWidth, targetHeight;

    if (mode === 'custom') {
        targetWidth = parseInt(document.getElementById('pixel-width-input').value) || 64;
        targetHeight = parseInt(document.getElementById('pixel-height-input').value) || 64;
        if (keepRatio) {
            // 保持比例,以宽度为准
            targetHeight = Math.round(targetWidth * originalHeight / originalWidth);
        }
    } else {
        const size = parseInt(document.getElementById('pixel-size-slider').value) || 64;
        if (mode === 'longside') {
            if (originalWidth >= originalHeight) {
                targetWidth = size;
                targetHeight = Math.round(size * originalHeight / originalWidth);
            } else {
                targetHeight = size;
                targetWidth = Math.round(size * originalWidth / originalHeight);
            }
        } else if (mode === 'width') {
            targetWidth = size;
            targetHeight = Math.round(size * originalHeight / originalWidth);
        } else if (mode === 'height') {
            targetHeight = size;
            targetWidth = Math.round(size * originalWidth / originalHeight);
        }
    }

    // 确保至少1像素
    targetWidth = Math.max(1, targetWidth);
    targetHeight = Math.max(1, targetHeight);

    return { width: targetWidth, height: targetHeight };
}

// 计算每个像素的显示大小(让预览图保持合适的大小)
function calculatePixelDisplaySize(targetWidth, targetHeight) {
    const maxDisplayWidth = 600;
    const maxDisplayHeight = 500;
    const pixelSizeByWidth = Math.floor(maxDisplayWidth / targetWidth);
    const pixelSizeByHeight = Math.floor(maxDisplayHeight / targetHeight);
    return Math.max(1, Math.min(pixelSizeByWidth, pixelSizeByHeight));
}

// 绘制像素画到Canvas
function drawPixelArt(ctx, blockMap, blockCounts, pixelSize, highlightBlockName = null) {
    const height = blockMap.length;
    const width = blockMap[0].length;

    // 先清空
    ctx.clearRect(0, 0, width * pixelSize, height * pixelSize);

    // 绘制所有像素方块
    for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
            const blockName = blockMap[y][x];
            if (!blockName) continue; // 透明像素

            const blockData = blockCounts[blockName];
            if (!blockData) continue;

            const [r, g, b] = blockData.color;
            ctx.fillStyle = `rgb(${r}, ${g}, ${b})`;
            ctx.fillRect(x * pixelSize, y * pixelSize, pixelSize, pixelSize);
        }
    }

    // 如果有高亮,绘制红框(同色所有方块)
    if (highlightBlockName) {
        ctx.strokeStyle = '#ff3b30';
        ctx.lineWidth = 1;

        for (let y = 0; y < height; y++) {
            for (let x = 0; x < width; x++) {
                if (blockMap[y][x] === highlightBlockName) {
                    // 如果是选中的像素,跳过(用RGB框单独画)
                    if (selectedPixel && selectedPixel.x === x && selectedPixel.y === y) continue;
                    ctx.strokeRect(
                        x * pixelSize + 0.5,
                        y * pixelSize + 0.5,
                        pixelSize - 1,
                        pixelSize - 1
                    );
                }
            }
        }
    }

    // 选中像素:RGB 动态变色框
    if (selectedPixel) {
        const sx = selectedPixel.x;
        const sy = selectedPixel.y;
        if (sy < height && sx < width && blockMap[sy][sx]) {
            const t = Date.now() / 500; // 动画速度
            const cr = Math.round(128 + 127 * Math.sin(t));
            const cg = Math.round(128 + 127 * Math.sin(t + 2.094)); // +120°
            const cb = Math.round(128 + 127 * Math.sin(t + 4.189)); // +240°
            ctx.strokeStyle = `rgb(${cr}, ${cg}, ${cb})`;
            ctx.lineWidth = 2;
            ctx.strokeRect(
                sx * pixelSize + 0.5,
                sy * pixelSize + 0.5,
                pixelSize - 1,
                pixelSize - 1
            );
        }
    }
}

// 生成像素画
function generatePixelArt() {
    if (!pixelOriginalImage) {
        showPixelStatus('请先上传图片', 'error');
        return;
    }

    const statusEl = document.getElementById('pixel-status');
    statusEl.textContent = '生成中...';
    statusEl.className = 'status';

    // 重置高亮和选中
    highlightedBlock = null;
    selectedPixel = null;

    // 用setTimeout让UI先更新
    setTimeout(() => {
        try {
            const targetSize = calculateTargetSize(pixelOriginalImage.width, pixelOriginalImage.height);
            const pixelSize = calculatePixelDisplaySize(targetSize.width, targetSize.height);

            // 获取色彩区分度和精简后的方块表
            const discrimination = parseInt(document.getElementById('pixel-discrimination-slider').value) || 100;
            const blocks = getReducedBlocks(discrimination);

            // 获取算法选择
            const colorAlgorithm = document.getElementById('pixel-color-algorithm').value || 'redmean';
            const ditherAlgorithm = document.getElementById('pixel-dither-algorithm').value || 'none';

            const canvas = document.getElementById('pixel-result-canvas');
            const ctx = canvas.getContext('2d');

            // 设置canvas显示尺寸
            canvas.width = targetSize.width * pixelSize;
            canvas.height = targetSize.height * pixelSize;

            // 创建临时canvas来缩放原图
            const tempCanvas = document.createElement('canvas');
            tempCanvas.width = targetSize.width;
            tempCanvas.height = targetSize.height;
            const tempCtx = tempCanvas.getContext('2d');
            tempCtx.drawImage(pixelOriginalImage, 0, 0, targetSize.width, targetSize.height);

            // 获取像素数据
            const imageData = tempCtx.getImageData(0, 0, targetSize.width, targetSize.height);
            const data = imageData.data;

            // 提取像素颜色
            const pixels = new Float32Array(targetSize.width * targetSize.height * 3);
            for (let i = 0; i < targetSize.width * targetSize.height; i++) {
                const srcIdx = i * 4;
                const dstIdx = i * 3;
                pixels[dstIdx] = data[srcIdx];
                pixels[dstIdx + 1] = data[srcIdx + 1];
                pixels[dstIdx + 2] = data[srcIdx + 2];
            }

            // 边缘保护:获取边缘强度
            const edgeStrength = parseInt(document.getElementById('pixel-edge-slider').value) || 0;
            let edgeMap = null;
            if (edgeStrength > 0) {
                edgeMap = computeSobelEdgeMap(pixels, targetSize.width, targetSize.height);
            }

            // 应用抖动算法
            let processedPixels = pixels;
            if (ditherAlgorithm === 'bayer' && edgeStrength === 0) {
                processedPixels = applyBayerDither(pixels, targetSize.width, targetSize.height, 0.8);
            } else if (ditherAlgorithm === 'floyd') {
                // Floyd-Steinberg 自带误差扩散,如果开启边缘保护则跳过
                if (edgeStrength > 0) {
                    processedPixels = applyFloydSteinbergDitherWithEdgeProtection(
                        pixels, targetSize.width, targetSize.height, blocks, colorAlgorithm, edgeMap, edgeStrength / 100
                    );
                } else {
                    processedPixels = applyFloydSteinbergDither(pixels, targetSize.width, targetSize.height, blocks, colorAlgorithm);
                }
            }

            // 统计方块和保存像素映射
            const blockCounts = {};
            let totalBlocks = 0;
            pixelBlockMap = [];

            for (let y = 0; y < targetSize.height; y++) {
                pixelBlockMap[y] = [];
                for (let x = 0; x < targetSize.width; x++) {
                    const i4 = (y * targetSize.width + x) * 4;
                    const i3 = (y * targetSize.width + x) * 3;
                    let r = processedPixels[i3];
                    let g = processedPixels[i3 + 1];
                    let b = processedPixels[i3 + 2];
                    const a = data[i4 + 3];

                    if (a < 50) {
                        pixelBlockMap[y][x] = null;
                        continue;
                    }

                    // 边缘保护:强边缘区域使用原始像素颜色匹配
                    if (edgeMap && edgeMap[y * targetSize.width + x] > (1 - edgeStrength / 100)) {
                        r = pixels[i3];
                        g = pixels[i3 + 1];
                        b = pixels[i3 + 2];
                    }

                    const block = findClosestBlock(r, g, b, blocks, colorAlgorithm);
                    const blockName = block.name;

                    pixelBlockMap[y][x] = blockName;

                    // 统计
                    if (!blockCounts[blockName]) {
                        blockCounts[blockName] = { count: 0, color: block.color };
                    }
                    blockCounts[blockName].count++;
                    totalBlocks++;
                }
            }

            // 绘制像素画
            drawPixelArt(ctx, pixelBlockMap, blockCounts, pixelSize);

            // 保存结果数据
            pixelResultData = {
                width: targetSize.width,
                height: targetSize.height,
                totalBlocks: totalBlocks,
                blockCounts: blockCounts,
                pixelSize: pixelSize,
            };

            // 显示结果
            document.getElementById('pixel-content-container').style.display = 'flex';

            // 更新统计信息
            document.getElementById('pixel-stats-size').textContent = `${targetSize.width} × ${targetSize.height}`;
            document.getElementById('pixel-stats-total').textContent = totalBlocks;
            document.getElementById('pixel-stats-types').textContent = Object.keys(blockCounts).length;

            // 渲染方块列表
            renderBlockList(blockCounts);

            showPixelStatus('生成完成!点击方块可高亮对应位置', 'success');

            // 如果是SVG模式,更新SVG预览
            if (currentPixelMode === 'svg') {
                updateSvgPreview();
            }
        } catch (e) {
            console.error('生成像素画失败:', e);
            showPixelStatus('生成失败:' + e.message, 'error');
        }
    }, 50);
}

// 更新当前选中显示
function updateSelectedBlockDisplay() {
    const selectedEl = document.getElementById('pixel-selected-block');
    const nameEl = document.getElementById('pixel-selected-name');
    const colorEl = document.getElementById('pixel-selected-color');
    const countEl = document.getElementById('pixel-selected-count');

    if (!selectedEl || !pixelResultData) return;

    if (highlightedBlock && pixelResultData.blockCounts[highlightedBlock]) {
        const data = pixelResultData.blockCounts[highlightedBlock];
        const [r, g, b] = data.color;
        nameEl.textContent = highlightedBlock;
        colorEl.style.background = `rgb(${r}, ${g}, ${b})`;
        countEl.textContent = data.count;
        selectedEl.style.display = 'block';
    } else {
        selectedEl.style.display = 'none';
    }
}

// 渲染方块列表
function renderBlockList(blockCounts) {
    const container = document.getElementById('pixel-block-list');
    if (!container) return;

    // 按数量排序
    const sorted = Object.entries(blockCounts).sort((a, b) => b[1].count - a[1].count);

    container.innerHTML = sorted.map(([name, data]) => {
        const [r, g, b] = data.color;
        const isHighlighted = highlightedBlock === name;
        return `
            <div class="pixel-block-item${isHighlighted ? ' highlighted' : ''}" data-block-name="${name}">
                <div class="swatch" style="background: rgb(${r}, ${g}, ${b});"></div>
                <span class="name">${name}</span>
                <span class="count">${data.count}</span>
            </div>
        `;
    }).join('');

    // 绑定点击事件
    container.querySelectorAll('.pixel-block-item').forEach(item => {
        item.addEventListener('click', () => {
            const blockName = item.getAttribute('data-block-name');
            toggleBlockHighlight(blockName);
        });
    });

    // 更新当前选中显示
    updateSelectedBlockDisplay();
}

// 切换方块高亮（从方块列表点击）
function toggleBlockHighlight(blockName) {
    if (!pixelBlockMap || !pixelResultData) return;

    if (highlightedBlock === blockName) {
        // 取消高亮
        highlightedBlock = null;
        selectedPixel = null;
    } else {
        // 设置高亮（同时清除选中像素）
        highlightedBlock = blockName;
        selectedPixel = null;
    }

    // 重新绘制
    const canvas = document.getElementById('pixel-result-canvas');
    const ctx = canvas.getContext('2d');
    drawPixelArt(ctx, pixelBlockMap, pixelResultData.blockCounts, pixelResultData.pixelSize, highlightedBlock);

    // 更新方块列表样式
    renderBlockList(pixelResultData.blockCounts);

    // 如果是SVG模式,也更新SVG
    if (currentPixelMode === 'svg') {
        updateSvgPreview();
    }
}

// 当前预览模式
let currentPixelMode = 'png'; // 'png' 或 'svg'

// 生成SVG代码
function generateSvg(blockMap, blockCounts, pixelSize, highlightBlock = null) {
    if (!blockMap || blockMap.length === 0) return '';

    const height = blockMap.length;
    const width = blockMap[0].length;
    const svgWidth = width * pixelSize;
    const svgHeight = height * pixelSize;

    let svgContent = `<svg xmlns="http://www.w3.org/2000/svg" width="${svgWidth}" height="${svgHeight}" viewBox="0 0 ${svgWidth} ${svgHeight}" style="max-width: 100%; height: auto; display: block; margin: 0 auto;">`;

    // 遍历每个像素,生成rect
    for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
            const blockName = blockMap[y][x];
            if (!blockName) continue;

            const blockData = blockCounts[blockName];
            if (!blockData) continue;

            const [r, g, b] = blockData.color;
            const px = x * pixelSize;
            const py = y * pixelSize;

            // 如果是高亮的方块,加边框
            if (highlightBlock && blockName === highlightBlock) {
                svgContent += `<rect x="${px}" y="${py}" width="${pixelSize}" height="${pixelSize}" fill="rgb(${r},${g},${b})" stroke="#ff3b30" stroke-width="1"/>`;
            } else {
                svgContent += `<rect x="${px}" y="${py}" width="${pixelSize}" height="${pixelSize}" fill="rgb(${r},${g},${b})"/>`;
            }
        }
    }

    svgContent += '</svg>';
    return svgContent;
}

// 更新SVG预览
function updateSvgPreview() {
    if (!pixelBlockMap || !pixelResultData) return;

    const svgEl = document.getElementById('pixel-result-svg');
    if (!svgEl) return;

    const svgContent = generateSvg(pixelBlockMap, pixelResultData.blockCounts, pixelResultData.pixelSize, highlightedBlock);
    svgEl.innerHTML = svgContent;
}

// 切换预览模式
function switchPixelMode(mode) {
    if (mode === currentPixelMode) return;

    currentPixelMode = mode;

    const canvas = document.getElementById('pixel-result-canvas');
    const svgEl = document.getElementById('pixel-result-svg');
    const pngBtn = document.getElementById('pixel-mode-png');
    const svgBtn = document.getElementById('pixel-mode-svg');
    const downloadBtn = document.getElementById('pixel-download-btn');
    const downloadSvgBtn = document.getElementById('pixel-download-svg-btn');

    if (!canvas || !svgEl || !pngBtn || !svgBtn) return;

    if (mode === 'png') {
        // 显示PNG
        canvas.style.display = '';
        svgEl.style.display = 'none';
        pngBtn.classList.add('active');
        svgBtn.classList.remove('active');
        // 切换下载按钮
        if (downloadBtn) downloadBtn.style.display = '';
        if (downloadSvgBtn) downloadSvgBtn.style.display = 'none';
    } else {
        // 显示SVG
        canvas.style.display = 'none';
        svgEl.style.display = '';
        pngBtn.classList.remove('active');
        svgBtn.classList.add('active');
        // 更新SVG内容
        updateSvgPreview();
        // 切换下载按钮
        if (downloadBtn) downloadBtn.style.display = 'none';
        if (downloadSvgBtn) downloadSvgBtn.style.display = '';
    }
}

// 全屏弹窗相关
let baseModalPixelSize = 20; // 100%缩放时的方块大小（打开弹窗时按预览区尺寸自适应）
let modalPixelSize = 20; // 弹窗中的方块大小

// 打开SVG全屏弹窗
function openSvgModal() {
    if (!pixelBlockMap || !pixelResultData) {
        showPixelStatus('请先生成像素画', 'error');
        return;
    }

    const modal = document.getElementById('pixel-svg-modal');
    if (!modal) return;

    modal.style.display = 'flex';

    // 100% 缩放 = 刚好铺满预览舞台，避免大图默认被裁切
    const stage = modal.querySelector('.pixel-svg-stage');
    if (stage && pixelResultData && pixelResultData.width && pixelResultData.height) {
        const fitWidth = (stage.clientWidth - 28) / pixelResultData.width;
        const fitHeight = (stage.clientHeight - 28) / pixelResultData.height;
        baseModalPixelSize = Math.max(2, Math.min(20, Math.floor(Math.min(fitWidth, fitHeight))));
    }

    // 初始化滑块值
    const slider = document.getElementById('pixel-svg-size-slider');
    const valueEl = document.getElementById('pixel-svg-size-value');
    if (slider && valueEl) {
        const scalePercent = parseInt(slider.value);
        modalPixelSize = Math.round(baseModalPixelSize * scalePercent / 100);
        valueEl.textContent = scalePercent + '%';
    }

    // 更新弹窗中的SVG
    updateModalSvg();
}

// 关闭SVG全屏弹窗
function closeSvgModal() {
    const modal = document.getElementById('pixel-svg-modal');
    if (modal) {
        modal.style.display = 'none';
    }
}

// 更新弹窗中的SVG
function updateModalSvg() {
    if (!pixelBlockMap || !pixelResultData) return;

    const svgEl = document.getElementById('pixel-svg-modal-svg');
    if (!svgEl) return;

    const svgContent = generateSvg(pixelBlockMap, pixelResultData.blockCounts, modalPixelSize, highlightedBlock);
    svgEl.innerHTML = svgContent;
}

// 下载SVG文件
function downloadSvgFile() {
    if (!pixelBlockMap || !pixelResultData) return;

    // 用原始像素大小生成SVG(1像素=1px,保持原始尺寸)
    const svgContent = generateSvg(pixelBlockMap, pixelResultData.blockCounts, 1, highlightedBlock);

    const blob = new Blob([svgContent], { type: 'image/svg+xml' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'pixel-art.svg';
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
}

// 显示状态

function showPixelStatus(message, type = '') {
    const statusEl = document.getElementById('pixel-status');
    if (!statusEl) return;
    statusEl.textContent = message;
    statusEl.className = 'status' + (type ? ' ' + type : '');
}

// 下载像素画图片(原始像素尺寸)
function downloadPixelImage() {
    if (!pixelBlockMap || !pixelResultData) return;

    // 创建原始尺寸的canvas
    const downloadCanvas = document.createElement('canvas');
    downloadCanvas.width = pixelResultData.width;
    downloadCanvas.height = pixelResultData.height;
    const downloadCtx = downloadCanvas.getContext('2d');

    // 绘制原始尺寸像素画
    drawPixelArt(downloadCtx, pixelBlockMap, pixelResultData.blockCounts, 1);

    const link = document.createElement('a');
    link.download = 'minecraft-pixel-art.png';
    link.href = downloadCanvas.toDataURL('image/png');
    link.click();
}

// 复制方块清单
function copyBlockList() {
    if (!pixelResultData) return;

    const sorted = Object.entries(pixelResultData.blockCounts).sort((a, b) => b[1].count - a[1].count);

    // 如果有高亮的方块,置顶显示
    if (highlightedBlock) {
        const highlightIndex = sorted.findIndex(([name]) => name === highlightedBlock);
        if (highlightIndex > 0) {
            const [highlightItem] = sorted.splice(highlightIndex, 1);
            sorted.unshift(highlightItem);
        }
    }
    let text = `Minecraft 像素画方块清单\n`;
    text += `尺寸:${pixelResultData.width} × ${pixelResultData.height}\n`;
    text += `总方块数:${pixelResultData.totalBlocks}\n`;
    text += `方块种类:${sorted.length}\n`;
    text += `\n---\n\n`;

    sorted.forEach(([name, data], index) => {
        text += `${index + 1}. ${name}: ${data.count} 个\n`;
    });

    navigator.clipboard.writeText(text).then(() => {
        showPixelStatus('方块清单已复制到剪贴板', 'success');
    }).catch(() => {
        // 降级方案
        const textarea = document.createElement('textarea');
        textarea.value = text;
        document.body.appendChild(textarea);
        textarea.select();
        document.execCommand('copy');
        document.body.removeChild(textarea);
        showPixelStatus('方块清单已复制到剪贴板', 'success');
    });
}

// 更新尺寸标签
function updateSizeLabel() {
    const mode = document.getElementById('pixel-size-mode').value;
    const sizeRow = document.getElementById('pixel-size-row');
    const customRow = document.getElementById('pixel-custom-row');
    const sizeLabel = document.querySelector('#pixel-size-row .setting-label');

    if (mode === 'custom') {
        sizeRow.style.display = 'none';
        customRow.style.display = 'flex';
    } else {
        sizeRow.style.display = 'flex';
        customRow.style.display = 'none';

        if (mode === 'longside') {
            sizeLabel.textContent = '长边像素:';
        } else if (mode === 'width') {
            sizeLabel.textContent = '宽度像素:';
        } else if (mode === 'height') {
            sizeLabel.textContent = '高度像素:';
        }
    }
}

// 初始化像素画页面
function initPixelArtPage() {
    const uploadArea = document.getElementById('pixel-upload-area');
    const fileInput = document.getElementById('pixel-file-input');
    const generateBtn = document.getElementById('pixel-generate-btn');
    const downloadBtn = document.getElementById('pixel-download-btn');
    const copyListBtn = document.getElementById('pixel-copy-list-btn');
    const resultCanvas = document.getElementById('pixel-result-canvas');
    const sizeMode = document.getElementById('pixel-size-mode');
    const sizeSlider = document.getElementById('pixel-size-slider');
    const sizeValue = document.getElementById('pixel-size-value');
    const keepRatio = document.getElementById('pixel-keep-ratio');
    const widthInput = document.getElementById('pixel-width-input');
    const heightInput = document.getElementById('pixel-height-input');
    const discriminationSlider = document.getElementById('pixel-discrimination-slider');
    const discriminationValue = document.getElementById('pixel-discrimination-value');
    const edgeSlider = document.getElementById('pixel-edge-slider');
    const edgeValue = document.getElementById('pixel-edge-value');

    if (!uploadArea) return;

    // 点击上传区域
    uploadArea.addEventListener('click', () => {
        fileInput.click();
    });

    // 拖拽上传
    uploadArea.addEventListener('dragover', (e) => {
        e.preventDefault();
        uploadArea.classList.add('is-dragover');
    });

    uploadArea.addEventListener('dragleave', () => {
        uploadArea.classList.remove('is-dragover');
    });

    uploadArea.addEventListener('drop', (e) => {
        e.preventDefault();
        uploadArea.classList.remove('is-dragover');

        const files = e.dataTransfer.files;
        if (files.length > 0 && files[0].type.startsWith('image/')) {
            handleImageFile(files[0]);
        }
    });

    // 文件选择
    fileInput.addEventListener('change', (e) => {
        if (e.target.files.length > 0) {
            handleImageFile(e.target.files[0]);
        }
    });

    // 尺寸模式切换
    sizeMode.addEventListener('change', updateSizeLabel);

    // 尺寸滑块
    sizeSlider.addEventListener('input', () => {
        sizeValue.textContent = sizeSlider.value;
    });

    // 色彩区分度滑块
    discriminationSlider.addEventListener('input', () => {
        discriminationValue.textContent = discriminationSlider.value;
    });

    // 边缘保护滑块
    edgeSlider.addEventListener('input', () => {
        const v = parseInt(edgeSlider.value);
        edgeValue.textContent = v === 0 ? '关闭' : v + '%';
    });

    // 保持比例 - 自定义模式下联动宽高
    widthInput.addEventListener('input', () => {
        if (keepRatio.checked && pixelOriginalImage) {
            const w = parseInt(widthInput.value) || 1;
            heightInput.value = Math.round(w * pixelOriginalImage.height / pixelOriginalImage.width);
        }
    });

    heightInput.addEventListener('input', () => {
        if (keepRatio.checked && pixelOriginalImage) {
            const h = parseInt(heightInput.value) || 1;
            widthInput.value = Math.round(h * pixelOriginalImage.width / pixelOriginalImage.height);
        }
    });

    // 生成按钮
    generateBtn.addEventListener('click', generatePixelArt);

    // 下载按钮
    downloadBtn.addEventListener('click', downloadPixelImage);

    // 复制清单按钮
    copyListBtn.addEventListener('click', copyBlockList);

    // RGB 动态框动画帧 ID
    let rgbAnimFrameId = null;

    // 启动 RGB 框动画循环
    function startRgbAnimation() {
        if (rgbAnimFrameId) return; // 已经在运行
        function animate() {
            if (!selectedPixel && !highlightedBlock) {
                rgbAnimFrameId = null;
                return;
            }
            const canvas = document.getElementById('pixel-result-canvas');
            const ctx = canvas.getContext('2d');
            drawPixelArt(ctx, pixelBlockMap, pixelResultData.blockCounts, pixelResultData.pixelSize, highlightedBlock);
            rgbAnimFrameId = requestAnimationFrame(animate);
        }
        rgbAnimFrameId = requestAnimationFrame(animate);
    }

    // 点击像素画中的像素：选中该像素 + 高亮同色方块 + 显示坐标
    resultCanvas.addEventListener('click', (e) => {
        if (!pixelBlockMap || !pixelResultData) return;

        const coordDisplay = document.getElementById('pixel-coordinate-display');
        const coordText = document.getElementById('pixel-coord-text');
        const coordBlock = document.getElementById('pixel-coord-block');

        const rect = resultCanvas.getBoundingClientRect();
        const scaleX = resultCanvas.width / rect.width;
        const scaleY = resultCanvas.height / rect.height;
        const x = Math.floor((e.clientX - rect.left) * scaleX / pixelResultData.pixelSize);
        const y = Math.floor((e.clientY - rect.top) * scaleY / pixelResultData.pixelSize);

        if (y >= 0 && y < pixelBlockMap.length && x >= 0 && x < pixelBlockMap[0].length) {
            const blockName = pixelBlockMap[y][x];

            // 设置选中像素（RGB动态框）
            if (selectedPixel && selectedPixel.x === x && selectedPixel.y === y) {
                // 再次点击同一像素：取消选中
                selectedPixel = null;
                highlightedBlock = null;
                coordDisplay.style.display = 'none';
            } else {
                // 选中新像素
                selectedPixel = { x, y };
                highlightedBlock = blockName; // 同色红框

                // 显示坐标（左下为 1,1）
                if (blockName) {
                    coordDisplay.style.display = 'block';
                    const displayY = pixelBlockMap.length - y;
                    coordText.textContent = `(${x + 1}, ${displayY})`;
                    const data = pixelResultData.blockCounts[blockName];
                    if (data) {
                        const [r, g, b] = data.color;
                        coordBlock.innerHTML = `<span style="display: inline-block; width: 14px; height: 14px; background: rgb(${r},${g},${b}); border-radius: 3px; vertical-align: middle; margin-right: 4px; border: 1px solid #e5e5e5;"></span><span style="color: #1d1d1f;">${blockName}</span>`;
                    }
                }

                // 启动 RGB 动画
                startRgbAnimation();
            }

            // 更新方块列表
            renderBlockList(pixelResultData.blockCounts);
        }
    });

    // 预览模式切换 - 位图
    const modePngBtn = document.getElementById('pixel-mode-png');
    if (modePngBtn) {
        modePngBtn.addEventListener('click', () => {
            switchPixelMode('png');
        });
    }

    // 预览模式切换 - 矢量图
    const modeSvgBtn = document.getElementById('pixel-mode-svg');
    if (modeSvgBtn) {
        modeSvgBtn.addEventListener('click', () => {
            switchPixelMode('svg');
        });
    }

    // 全屏按钮
    const fullscreenBtn = document.getElementById('pixel-fullscreen-btn');
    if (fullscreenBtn) {
        fullscreenBtn.addEventListener('click', openSvgModal);
    }

    // 弹窗关闭按钮
    const modalCloseBtn = document.getElementById('pixel-svg-modal-close');
    if (modalCloseBtn) {
        modalCloseBtn.addEventListener('click', closeSvgModal);
    }

    // 点击弹窗遮罩层关闭
    const svgModal = document.getElementById('pixel-svg-modal');
    if (svgModal) {
        svgModal.addEventListener('click', (e) => {
            if (e.target === svgModal) {
                closeSvgModal();
            }
        });
    }

    // 弹窗缩放滑块
    const svgSizeSlider = document.getElementById('pixel-svg-size-slider');
    const svgSizeValue = document.getElementById('pixel-svg-size-value');
    if (svgSizeSlider && svgSizeValue) {
        svgSizeSlider.addEventListener('input', () => {
            const scalePercent = parseInt(svgSizeSlider.value);
            modalPixelSize = Math.round(baseModalPixelSize * scalePercent / 100);
            svgSizeValue.textContent = scalePercent + '%';
            updateModalSvg();
        });
    }

    // 下载SVG按钮(预览区)
    const downloadSvgBtn = document.getElementById('pixel-download-svg-btn');
    if (downloadSvgBtn) {
        downloadSvgBtn.addEventListener('click', downloadSvgFile);
    }

    // 下载SVG按钮(弹窗里)
    const modalDownloadBtn = document.getElementById('pixel-svg-download-btn');
    if (modalDownloadBtn) {
        modalDownloadBtn.addEventListener('click', downloadSvgFile);
    }
}

// 处理图片文件
function handleImageFile(file) {
    const reader = new FileReader();
    reader.onload = (e) => {
        const img = new Image();
        img.onload = () => {
            pixelOriginalImage = img;

            // 显示原图预览
            const preview = document.getElementById('pixel-original-preview');
            const previewImg = document.getElementById('pixel-original-img');
            if (preview && previewImg) {
                previewImg.src = e.target.result;
                preview.style.display = 'block';
            }

            // 启用生成按钮
            const generateBtn = document.getElementById('pixel-generate-btn');
            if (generateBtn) {
                generateBtn.disabled = false;
            }

            // 如果是自定义模式,更新高度
            const keepRatio = document.getElementById('pixel-keep-ratio');
            const widthInput = document.getElementById('pixel-width-input');
            const heightInput = document.getElementById('pixel-height-input');
    const discriminationSlider = document.getElementById('pixel-discrimination-slider');
    const discriminationValue = document.getElementById('pixel-discrimination-value');
            if (keepRatio.checked && widthInput && heightInput) {
                const w = parseInt(widthInput.value) || 64;
                heightInput.value = Math.round(w * img.height / img.width);
            }

            showPixelStatus('图片已加载,点击生成按钮开始', 'success');
        };
        img.onerror = () => {
            showPixelStatus('图片加载失败', 'error');
        };
        img.src = e.target.result;
    };
    reader.readAsDataURL(file);
}

// 页面加载完成后初始化
document.addEventListener('DOMContentLoaded', () => {
    initPixelArtPage();
});

// ============ 全局函数暴露（放在文件末尾，确保所有函数已定义） ============
window.closeLoginModal = closeLoginModal;
window.handleLoginClick = handleLoginClick;
window.showQuickLogin = showQuickLogin;
window.selectQuickLogin = selectQuickLogin;
window.deleteQuickLogin = deleteQuickLogin;
window.copyToken = copyToken;
