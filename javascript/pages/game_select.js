$(document).ready(function () {
  var socket = io('/home');
  var $input = $('#room_code_input');
  var $submit = $('#join_submit');
  var $error = $('#join_error');

  function normalizeCode(s) {
    return String(s || '')
      .toUpperCase()
      .replace(/[^A-Z0-9]/g, '');
  }

  function showError(message) {
    $error.text(message || '');
    $input.attr('aria-invalid', message ? 'true' : 'false');
  }

  function setBusy(busy) {
    $submit.prop('disabled', busy).text(busy ? 'Joining…' : 'Join');
  }

  // Keep the box uppercase and free of stray characters as the player types.
  $input.on('input', function () {
    var cleaned = normalizeCode(this.value);
    if (cleaned !== this.value) {
      this.value = cleaned;
    }
    showError('');
  });

  $('#join_form').on('submit', function (e) {
    e.preventDefault();
    var code = normalizeCode($input.val());
    if (!code) {
      showError('Enter the room code from the host screen.');
      $input.trigger('focus');
      return;
    }
    if (!socket.connected) {
      showError('Still connecting to the game server. Try again in a moment.');
      return;
    }
    setBusy(true);
    socket.emit('room code sent', code);
  });

  socket.on('room code validated', function (valid) {
    if (!valid) {
      setBusy(false);
      showError("That code doesn't match a game. Check the host screen and try again.");
      $input.trigger('focus').trigger('select');
    }
  });

  socket.on('send to room', function (redirectUrl) {
    window.location.href = redirectUrl;
  });

  socket.on('disconnect', function () {
    setBusy(false);
  });
});
