// options.js - Stores upload URL and auth credentials in browser.storage.local

document.addEventListener('DOMContentLoaded', async () => {
  const uploadUrlInput = document.getElementById('uploadUrl');
  const authUserInput = document.getElementById('authUser');
  const authPassInput = document.getElementById('authPass');
  const saveButton = document.getElementById('save');
  const statusDiv = document.getElementById('status');

  // Load current settings
  const settings = await browser.storage.local.get(['uploadUrl', 'authUser', 'authPass']);
  if (settings.uploadUrl) uploadUrlInput.value = settings.uploadUrl;
  if (settings.authUser) authUserInput.value = settings.authUser;
  if (settings.authPass) authPassInput.value = settings.authPass;

  // Save
  saveButton.addEventListener('click', async () => {
    const uploadUrl = uploadUrlInput.value.trim();
    const authUser = authUserInput.value.trim();
    const authPass = authPassInput.value;
    
    try {
      await browser.storage.local.set({
        uploadUrl: uploadUrl || null,
        authUser: authUser || null,
        authPass: authPass || null
      });
      statusDiv.textContent = 'Settings saved! ' + (uploadUrl ? 'ZIPs will be uploaded.' : 'ZIPs will be stored locally.');
      setTimeout(() => { statusDiv.textContent = ''; }, 3000);
    } catch (error) {
      statusDiv.textContent = 'Error saving: ' + error.message;
      statusDiv.style.color = '#ff0000';
    }
  });
});
